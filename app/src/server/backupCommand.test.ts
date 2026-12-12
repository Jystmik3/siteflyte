// The off-site backup and restore commands (scripts/copy-backup.mjs, copy-restore.mjs and
// backup-lib.mjs). No rclone or wrangler is run: every command goes through a stand-in.
// backupCommand.fixture.sql is a real `wrangler d1 export` (of a local database with the
// migrations applied and a few made-up rows), so the SQL rewrite is tested on what wrangler
// actually writes.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  accountIdFromConfig,
  backupPaths,
  buildManifest,
  bytes,
  checkExport,
  compareCounts,
  countRowsSql,
  maskEnv,
  missingMigrations,
  parseBackupArgs,
  parseInsert,
  parseRcloneSize,
  parseRestoreArgs,
  pickExport,
  r2Credentials,
  rcloneCopyArgs,
  rcloneEnv,
  rcloneSyncArgs,
  restoreRefusal,
  restoreSql,
  selectExpired,
  splitSql,
  stamp,
  stampDate,
  summaryLines,
  wranglerExportArgs,
  wranglerFileArgs,
} from "../../scripts/backup-lib.mjs";
import { backupCopy, type Run } from "../../scripts/copy-backup.mjs";
import { restoreCopy } from "../../scripts/copy-restore.mjs";

const fixture = readFileSync(
  new URL("./backupCommand.fixture.sql", import.meta.url),
  "utf8",
);
const template = readFileSync(
  new URL("../../wrangler.jsonc", import.meta.url),
  "utf8",
);
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const CREDS = {
  accountId: ACCOUNT,
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "SECRETEXAMPLE",
};

/** A database with the real migrations, like a copy fresh from copy:new. */
function migrated() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    for (const s of readFileSync(`drizzle/${file}`, "utf8").split(
      "--> statement-breakpoint",
    ))
      if (s.trim()) db.exec(s);
  return db;
}

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "sf-backup-test-"));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("stamps", () => {
  it("are UTC to the second and read back", () => {
    const d = new Date("2026-12-12T09:30:05.123Z");
    expect(stamp(d)).toBe("20261212T093005Z");
    expect(stampDate("20261212T093005Z")?.toISOString()).toBe(
      "2026-12-12T09:30:05.000Z",
    );
  });
  it("refuses anything else", () => {
    for (const bad of [
      "20261312T093005Z",
      "20261212T093005",
      "2026-12-12",
      "../x",
      "",
      undefined,
    ])
      expect(stampDate(bad)).toBeNull();
  });
});

describe("parseBackupArgs", () => {
  it("takes one copy or --all, and a folder", () => {
    expect(parseBackupArgs(["acme", "--to", "D:\\backups"])).toEqual({
      all: false,
      name: "acme",
      to: "D:\\backups",
      keepDays: 90,
      skipUploads: false,
      dryRun: false,
    });
    const all = parseBackupArgs([
      "--all",
      "--to",
      "/mnt/nas",
      "--keep-days",
      "30",
      "--skip-uploads",
      "--dry-run",
    ]);
    expect(all).toMatchObject({
      all: true,
      name: null,
      keepDays: 30,
      skipUploads: true,
      dryRun: true,
    });
  });
  it("refuses a missing folder, a bad name, bad days, or a name with --all", () => {
    expect(() => parseBackupArgs(["acme"])).toThrow("--to");
    expect(() => parseBackupArgs(["Acme", "--to", "x"])).toThrow("copy name");
    expect(() =>
      parseBackupArgs(["acme", "--to", "x", "--keep-days", "0"]),
    ).toThrow("--keep-days");
    expect(() =>
      parseBackupArgs(["acme", "--to", "x", "--keep-days", "ten"]),
    ).toThrow("--keep-days");
    expect(() => parseBackupArgs(["acme", "--all", "--to", "x"])).toThrow(
      "Usage",
    );
    expect(() => parseBackupArgs(["acme", "--to", "x", "--wipe"])).toThrow(
      "Unknown option",
    );
  });
});

describe("parseRestoreArgs", () => {
  it("takes a copy, a folder and another copy", () => {
    expect(
      parseRestoreArgs([
        "acme",
        "--from",
        "D:\\b",
        "--into",
        "staging",
        "--at",
        "20261212T093005Z",
        "--yes",
      ]),
    ).toEqual({
      name: "acme",
      from: "D:\\b",
      into: "staging",
      at: "20261212T093005Z",
      yes: true,
    });
  });
  it("never restores a copy into itself, and has no flag to", () => {
    expect(() =>
      parseRestoreArgs(["acme", "--from", "b", "--into", "acme"]),
    ).toThrow("never restored into acme");
    expect(() =>
      parseRestoreArgs(["acme", "--from", "b", "--into", "acme", "--force"]),
    ).toThrow("Unknown option");
  });
  it("needs --from and --into, and a real stamp for --at", () => {
    expect(() => parseRestoreArgs(["acme", "--into", "staging"])).toThrow(
      "--from",
    );
    expect(() => parseRestoreArgs(["acme", "--from", "b"])).toThrow("--into");
    expect(() =>
      parseRestoreArgs([
        "acme",
        "--from",
        "b",
        "--into",
        "staging",
        "--at",
        "yesterday",
      ]),
    ).toThrow("--at");
  });
});

describe("paths, picking and retention", () => {
  it("lays one run out under <folder>/<name>", () => {
    const p = backupPaths("B", "acme", "20261212T093005Z");
    expect(p.d1File).toBe(join("B", "acme", "d1", "20261212T093005Z.sql"));
    expect(p.current).toBe(join("B", "acme", "r2", "current"));
    expect(p.changed).toBe(
      join("B", "acme", "r2", "changed", "20261212T093005Z"),
    );
    expect(p.manifest).toBe(
      join("B", "acme", "manifest-20261212T093005Z.json"),
    );
  });

  it("picks the newest export, or the one asked for", () => {
    const files = [
      "20261210T090000Z.sql",
      "20261212T090000Z.sql",
      "20261211T090000Z.sql",
      "notes.txt",
    ];
    expect(pickExport(files)).toBe("20261212T090000Z.sql");
    expect(pickExport(files, "20261210T090000Z")).toBe("20261210T090000Z.sql");
    expect(() => pickExport(files, "20261201T090000Z")).toThrow(
      "no export 20261201T090000Z",
    );
    expect(() => pickExport(["notes.txt"])).toThrow("no database export");
  });

  it("removes what is older than the days kept, but always keeps the 3 newest exports", () => {
    const now = new Date("2026-12-12T12:00:00Z");
    const exports = [
      "20260101T000000Z.sql",
      "20260102T000000Z.sql",
      "20260103T000000Z.sql",
      "20260104T000000Z.sql",
      "20261201T000000Z.sql",
      "keep-me.sql",
    ];
    const changed = ["20260101T000000Z", "20261201T000000Z", "not-a-stamp"];
    expect(selectExpired({ exports, changed, now, keepDays: 90 })).toEqual({
      exports: ["20260101T000000Z.sql", "20260102T000000Z.sql"],
      changed: ["20260101T000000Z"],
    });
    // Months without a backup: the 3 newest stay however old they are.
    expect(
      selectExpired({
        exports: exports.slice(0, 3),
        changed: [],
        now,
        keepDays: 1,
      }).exports,
    ).toEqual([]);
  });
});

describe("checkExport", () => {
  it("passes a whole export and catches an empty or partial one", () => {
    expect(checkExport(fixture)).toBeNull();
    expect(checkExport("")).toMatch("empty");
    expect(
      checkExport(
        "PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE `users` (`id` text);",
      ),
    ).toMatch("sites");
    expect(
      checkExport('CREATE TABLE IF NOT EXISTS "sites" (code text);'),
    ).toBeNull();
  });
});

describe("credentials and rclone's environment", () => {
  it("come from the environment, the account id also from the config", () => {
    expect(
      r2Credentials({
        R2_ACCESS_KEY_ID: "a",
        R2_SECRET_ACCESS_KEY: "s",
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
      }),
    ).toEqual({
      accountId: ACCOUNT,
      accessKeyId: "a",
      secretAccessKey: "s",
    });
    expect(
      r2Credentials(
        { R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "s" },
        ACCOUNT,
      ).accountId,
    ).toBe(ACCOUNT);
    expect(accountIdFromConfig(template)).toBeNull();
    expect(
      accountIdFromConfig(
        `{ // a copy\n "name": "x", "account_id": "${ACCOUNT}" }`,
      ),
    ).toBe(ACCOUNT);
  });

  it("name what is missing without showing any value", () => {
    let message = "";
    try {
      r2Credentials({ R2_SECRET_ACCESS_KEY: "TOPSECRET" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("R2_ACCESS_KEY_ID");
    expect(message).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(message).not.toContain("R2_SECRET_ACCESS_KEY");
    expect(message).not.toContain("TOPSECRET");
    expect(() =>
      r2Credentials({
        R2_ACCESS_KEY_ID: "a",
        R2_SECRET_ACCESS_KEY: "s",
        CLOUDFLARE_ACCOUNT_ID: "nope",
      }),
    ).toThrow("not an account id");
  });

  it("set up an R2 remote through environment variables only", () => {
    const env = rcloneEnv(CREDS);
    expect(env).toMatchObject({
      RCLONE_CONFIG_SITEFLYTER2_TYPE: "s3",
      RCLONE_CONFIG_SITEFLYTER2_PROVIDER: "Cloudflare",
      RCLONE_CONFIG_SITEFLYTER2_ACCESS_KEY_ID: "AKIDEXAMPLE",
      RCLONE_CONFIG_SITEFLYTER2_SECRET_ACCESS_KEY: "SECRETEXAMPLE",
      RCLONE_CONFIG_SITEFLYTER2_ENDPOINT: `https://${ACCOUNT}.r2.cloudflarestorage.com`,
      RCLONE_CONFIG_SITEFLYTER2_NO_CHECK_BUCKET: "true",
    });
    const shown = JSON.stringify(maskEnv(env));
    expect(shown).not.toContain("AKIDEXAMPLE");
    expect(shown).not.toContain("SECRETEXAMPLE");
    expect(shown).toContain(ACCOUNT);
  });
});

describe("command lines", () => {
  it("export the remote database without asking", () => {
    expect(
      wranglerExportArgs({
        database: "siteflyte-acme",
        config: "wrangler.acme.jsonc",
        output: "o.sql",
      }),
    ).toEqual([
      "d1",
      "export",
      "siteflyte-acme",
      "--remote",
      "--config",
      "wrangler.acme.jsonc",
      "--output",
      "o.sql",
      "--skip-confirmation",
    ]);
    expect(
      wranglerFileArgs({ config: "wrangler.staging.jsonc", file: "r.sql" }),
    ).toEqual([
      "d1",
      "execute",
      "DB",
      "--remote",
      "--config",
      "wrangler.staging.jsonc",
      "--file",
      "r.sql",
      "--yes",
    ]);
  });

  it("mirror with a backup folder, checksums, and the uploads left out on request", () => {
    const a = rcloneSyncArgs({
      bucket: "siteflyte-acme-files",
      current: "C",
      changed: "X",
      skipUploads: false,
    });
    expect(a.slice(0, 5)).toEqual([
      "sync",
      "siteflyter2:siteflyte-acme-files",
      "C",
      "--backup-dir",
      "X",
    ]);
    expect(a).toContain("--checksum");
    expect(a).not.toContain("--exclude");
    const b = rcloneSyncArgs({
      bucket: "b",
      current: "C",
      changed: "X",
      skipUploads: true,
    });
    expect(b.slice(-2)).toEqual(["--exclude", "sites/*/jobs/**"]);
    // A restore copies; it never deletes from the bucket.
    expect(rcloneCopyArgs({ current: "C", bucket: "t" }).slice(0, 3)).toEqual([
      "copy",
      "C",
      "siteflyter2:t",
    ]);
  });

  it("carry no secret", () => {
    const all = [
      ...rcloneSyncArgs({
        bucket: "b",
        current: "C",
        changed: "X",
        skipUploads: true,
      }),
      ...rcloneCopyArgs({ current: "C", bucket: "t" }),
    ].join(" ");
    expect(all).not.toMatch(/AKIDEXAMPLE|SECRETEXAMPLE|access.key|secret/i);
  });

  it("read rclone's size report", () => {
    expect(
      parseRcloneSize('{"count":2,"bytes":11,"sizeless":0,"fs":"C:/x"}\n'),
    ).toEqual({ count: 2, bytes: 11 });
    expect(() => parseRcloneSize("ERROR : directory not found")).toThrow(
      "size",
    );
  });
});

describe("splitSql and parseInsert", () => {
  it("split on semicolons outside quotes and comments", () => {
    const sql =
      "INSERT INTO t (a) VALUES('x;y');\n-- a; comment\nINSERT INTO \"t;2\" (a) VALUES('it''s');/* ; */\n";
    expect(splitSql(sql)).toEqual([
      "INSERT INTO t (a) VALUES('x;y')",
      "-- a; comment\nINSERT INTO \"t;2\" (a) VALUES('it''s')",
    ]);
  });
  it("keep a trigger whole", () => {
    const sql =
      "CREATE TRIGGER x AFTER INSERT ON t BEGIN UPDATE t SET a=1; DELETE FROM u; END;\nSELECT 1;";
    expect(splitSql(sql)).toHaveLength(2);
  });
  it("read table, columns and rows", () => {
    expect(
      parseInsert(
        `INSERT INTO "a""b" ("x","y") VALUES(1,replace('p\\nq','\\n',char(10))),(2,'r, s')`,
      ),
    ).toEqual({
      table: 'a"b',
      columns: ["x", "y"],
      rows: [
        ["1", "replace('p\\nq','\\n',char(10))"],
        ["2", "'r, s'"],
      ],
    });
  });
});

describe("restoreSql on a real wrangler export", () => {
  const plan = restoreSql(fixture);

  it("counts the rows of every table and reads the source's migrations", () => {
    expect(plan.rows).toMatchObject({
      sites: 2,
      users: 1,
      markups: 1,
      share_links: 1,
      deleted_flights: 1,
      sessions: 0,
    });
    expect(plan.rows).not.toHaveProperty("d1_migrations");
    expect(plan.migrations).toHaveLength(16);
    expect(plan.migrations[0]).toBe("0000_pale_veda.sql");
  });

  it("keeps no schema statements and no migration record, and empties tables before loading", () => {
    expect(plan.sql).not.toMatch(/CREATE|d1_migrations|sqlite_sequence/);
    const lines = plan.sql.trim().split("\n");
    expect(lines[0]).toBe("PRAGMA defer_foreign_keys=TRUE;");
    const lastDelete =
      lines.length - 1 - [...lines].reverse().findIndex((l) => l.startsWith("DELETE FROM"));
    const firstInsert = lines.findIndex((l) => l.startsWith("INSERT INTO"));
    expect(lastDelete).toBeLessThan(firstInsert);
    expect(lines.filter((l) => l.startsWith("DELETE FROM"))).toHaveLength(
      Object.keys(plan.rows).length,
    );
  });

  it("loads into a freshly migrated copy, replacing the rows it made for itself", () => {
    const db = migrated();
    db.exec(
      "INSERT INTO users (id,email,role,state,created_by,created_at) VALUES ('own','owner@example.com','owner','active','own',1)",
    );
    db.exec(plan.sql);
    const row = db
      .prepare(countRowsSql(Object.keys(plan.rows)))
      .get() as Record<string, unknown>;
    expect(compareCounts(plan.rows, row)).toEqual([]);
    expect(db.prepare("SELECT id FROM users").all()).toEqual([{ id: "u1" }]);
    const abc = db
      .prepare("SELECT name, client FROM sites WHERE code='abc'")
      .get() as { name: string; client: string };
    expect(abc).toEqual({
      name: "Main St; phase 1",
      client: "Line one\nline two",
    });
    expect(db.prepare("SELECT detail FROM markups").get()).toEqual({
      detail: 'a "quoted" note',
    });
    // Running it again gives the same result: nothing doubles.
    db.exec(plan.sql);
    expect(
      compareCounts(
        plan.rows,
        db.prepare(countRowsSql(Object.keys(plan.rows))).get() as Record<
          string,
          unknown
        >,
      ),
    ).toEqual([]);
  });

  it("loads a backup from older code (fewer columns) into a copy on newer code", () => {
    const older = fixture.replace(
      /INSERT INTO "markups" \(("[^"]+",?)+\) VALUES\(.*\);/,
      `INSERT INTO "markups" ("id","site_code","n","kind","geometry","label","detail","by","created_at") VALUES('m1','abc',1,'pin','{}','Crack','x','u1','2026-01-01');`,
    );
    expect(older).not.toBe(fixture);
    expect(older).not.toContain('"opacity"');
    const db = migrated();
    db.exec(restoreSql(older).sql);
    expect(db.prepare("SELECT opacity, owner FROM markups").get()).toEqual({
      opacity: 100,
      owner: null,
    });
  });

  it("refuses a statement it does not know rather than guess", () => {
    expect(() => restoreSql(`${fixture}\nDROP TABLE sites;`)).toThrow(
      "does not know: DROP TABLE",
    );
  });

  it("says which tables differ", () => {
    expect(
      compareCounts({ sites: 2, users: 1 }, { sites: 2, users: 0 }),
    ).toEqual([{ table: "users", expected: 1, found: 0 }]);
    expect(compareCounts({ sites: 2 }, undefined)).toEqual([
      { table: "sites", expected: 2, found: null },
    ]);
  });
});

describe("restoreRefusal", () => {
  const ok = {
    name: "acme",
    into: "staging",
    source: { bucket: "siteflyte-acme-files", database: "siteflyte-acme" },
    target: {
      bucket: "siteflyte-staging-files",
      database: "siteflyte-staging",
    },
    sites: 0,
    bucket: { count: 0, bytes: 0 },
    missingMigrations: [] as string[],
  };
  it("lets an empty, up-to-date other copy through", () => {
    expect(restoreRefusal(ok)).toBeNull();
  });
  it("refuses a target with sites, files, the source's own bucket or database, or older code", () => {
    expect(restoreRefusal({ ...ok, sites: 3 })).toContain(
      "already has 3 sites",
    );
    expect(
      restoreRefusal({ ...ok, bucket: { count: 12, bytes: 3_400_000 } }),
    ).toContain("already holds 12 files (3.4 MB)");
    expect(
      restoreRefusal({
        ...ok,
        target: { ...ok.target, bucket: "siteflyte-acme-files" },
      }),
    ).toContain("bucket the backup was taken from");
    expect(
      restoreRefusal({
        ...ok,
        target: { ...ok.target, database: "siteflyte-acme" },
      }),
    ).toContain("database the backup was taken from");
    expect(restoreRefusal({ ...ok, sites: null })).toContain("no sites table");
    expect(
      restoreRefusal({ ...ok, missingMigrations: ["0015_job_activity.sql"] }),
    ).toContain("copy:update staging");
    expect(restoreRefusal({ ...ok, into: "acme" })).toContain(
      "the copy the backup is of",
    );
    // Every reason is listed, not just the first.
    expect(
      restoreRefusal({
        ...ok,
        sites: 1,
        bucket: { count: 1, bytes: 1 },
      })?.split("\n  - "),
    ).toHaveLength(3);
  });
  it("finds the migrations the target lacks", () => {
    expect(
      missingMigrations(
        ["a.sql", "b.sql", "c.sql"],
        ["a.sql", "c.sql", "d.sql"],
      ),
    ).toEqual(["b.sql"]);
  });
});

describe("manifest", () => {
  it("records each step and reads as a short summary", () => {
    const m = buildManifest({
      copy: "acme",
      bucket: "siteflyte-acme-files",
      database: "siteflyte-acme",
      runStamp: "20261212T093005Z",
      started: new Date("2026-12-12T09:30:05Z"),
      finished: new Date("2026-12-12T09:41:00Z"),
      keepDays: 90,
      skipUploads: false,
      d1: { ok: true, bytes: 52_000 },
      r2: {
        ok: true,
        exit: 0,
        current: { count: 1200, bytes: 8_100_000_000 },
        moved: 3,
      },
      retention: { exports: ["20260901T000000Z.sql"], changed: [] },
      tools: { node: "v22", wrangler: "4.1", rclone: "rclone v1.76.0" },
    });
    expect(m).toMatchObject({
      ok: true,
      d1: { file: "d1/20261212T093005Z.sql" },
      r2: {
        rcloneExit: 0,
        movedToChanged: 3,
        changedFolder: "r2/changed/20261212T093005Z",
      },
    });
    const text = summaryLines(m).join("\n");
    expect(text).toContain("acme: backed up");
    expect(text).toContain("1200 files, 8.1 GB");
    expect(text).toContain("removed   1 export(s)");
    const failed = buildManifest({
      ...m,
      runStamp: m.stamp,
      started: new Date(),
      finished: new Date(),
      keepDays: 90,
      skipUploads: true,
      copy: "acme",
      d1: { ok: false, error: "boom" },
      r2: { ok: true, exit: 0, current: { count: 0, bytes: 0 } },
      tools: {},
    });
    expect(failed.ok).toBe(false);
    expect(summaryLines(failed).join("\n")).toContain("BACKUP FAILED");
    expect(bytes(999)).toBe("999 bytes");
  });
});

// ---------- the commands, with stand-ins for wrangler and rclone

type Call = { tool: string; args: string[]; env?: Record<string, string> };

function fakeTools(handlers: {
  export?: (out: string) => number;
  sync?: (current: string, changed: string) => number;
  sizes?: Record<string, { count: number; bytes: number }>;
  query?: (sql: string) => unknown[];
  file?: (path: string) => number;
  copy?: () => number;
}) {
  const calls: Call[] = [];
  const run: Run = (tool, args, opts = {}) => {
    calls.push({ tool, args, env: opts.env });
    if (tool === "wrangler" && args[1] === "export")
      return {
        status: handlers.export?.(args[args.indexOf("--output") + 1]) ?? 0,
        out: "",
      };
    if (tool === "wrangler" && args.includes("--file"))
      return {
        status: handlers.file?.(args[args.indexOf("--file") + 1]) ?? 0,
        out: "",
      };
    if (tool === "wrangler" && args.includes("--command")) {
      const rows = handlers.query?.(args[args.indexOf("--command") + 1]) ?? [];
      return {
        status: 0,
        out: JSON.stringify([{ results: rows, success: true }]),
      };
    }
    if (tool === "rclone" && args[0] === "sync")
      return { status: handlers.sync?.(args[2], args[4]) ?? 0, out: "" };
    if (tool === "rclone" && args[0] === "copy")
      return { status: handlers.copy?.() ?? 0, out: "" };
    if (tool === "rclone" && args[0] === "size") {
      const s = handlers.sizes?.[args[1]] ?? { count: 0, bytes: 0 };
      return { status: 0, out: JSON.stringify({ ...s, sizeless: 0 }) };
    }
    return { status: 1, out: "unexpected call" };
  };
  return { run, calls };
}

const copy = {
  file: "wrangler.acme.jsonc",
  database: "siteflyte-acme",
  bucket: "siteflyte-acme-files",
};
const quiet = () => {};

describe("backupCopy", () => {
  it("exports, mirrors, prunes and writes a manifest", () => {
    const folder = temp();
    const root = join(folder, "acme");
    mkdirSync(join(root, "d1"), { recursive: true });
    for (const s of [
      "20260101T000000Z",
      "20260102T000000Z",
      "20260103T000000Z",
      "20260104T000000Z",
    ])
      writeFileSync(join(root, "d1", `${s}.sql`), fixture);
    mkdirSync(join(root, "r2", "changed", "20260101T000000Z"), {
      recursive: true,
    });
    const { run, calls } = fakeTools({
      export: (out) => (writeFileSync(out, fixture), 0),
      sync: (current, changed) => {
        mkdirSync(join(changed, "sites", "abc"), { recursive: true });
        writeFileSync(join(changed, "sites", "abc", "old.png"), "x");
        writeFileSync(join(changed, "logo.png"), "y");
        return 0;
      },
      sizes: { [join(root, "r2", "current")]: { count: 5, bytes: 500 } },
    });
    const m = backupCopy({
      copy,
      credentials: CREDS,
      folder,
      keepDays: 90,
      skipUploads: true,
      dryRun: false,
      run,
      now: () => new Date("2026-12-12T09:30:05Z"),
      log: quiet,
      tools: {},
    });
    expect(m).toMatchObject({
      ok: true,
      d1: { ok: true, bytes: Buffer.byteLength(fixture) },
      r2: { ok: true, movedToChanged: 2, current: { count: 5, bytes: 500 } },
    });
    expect(m?.retention).toEqual({
      exports: ["20260101T000000Z.sql", "20260102T000000Z.sql"],
      changed: ["20260101T000000Z"],
    });
    expect(readdirSync(join(root, "d1")).sort()).toEqual([
      "20260103T000000Z.sql",
      "20260104T000000Z.sql",
      "20261212T093005Z.sql",
    ]);
    expect(existsSync(join(root, "r2", "changed", "20260101T000000Z"))).toBe(
      false,
    );
    expect(
      JSON.parse(
        readFileSync(join(root, "manifest-20261212T093005Z.json"), "utf8"),
      ).ok,
    ).toBe(true);
    // The secret goes to rclone in its environment, and nowhere else.
    const sync = calls.find((c) => c.args[0] === "sync")!;
    expect(sync.env?.RCLONE_CONFIG_SITEFLYTER2_SECRET_ACCESS_KEY).toBe(
      "SECRETEXAMPLE",
    );
    expect(sync.args).toContain("--exclude");
    expect(calls.flatMap((c) => c.args).join(" ")).not.toContain(
      "SECRETEXAMPLE",
    );
    expect(
      readFileSync(join(root, "manifest-20261212T093005Z.json"), "utf8"),
    ).not.toContain("SECRETEXAMPLE");
  });

  it("fails, keeps old backups, and drops a broken export", () => {
    const folder = temp();
    const root = join(folder, "acme");
    mkdirSync(join(root, "d1"), { recursive: true });
    for (const s of [
      "20260101T000000Z",
      "20260102T000000Z",
      "20260103T000000Z",
      "20260104T000000Z",
    ])
      writeFileSync(join(root, "d1", `${s}.sql`), fixture);
    const { run } = fakeTools({
      export: (out) => (
        writeFileSync(out, "PRAGMA defer_foreign_keys=TRUE;"),
        0
      ),
      sync: () => 0,
    });
    const m = backupCopy({
      copy,
      credentials: CREDS,
      folder,
      keepDays: 90,
      skipUploads: false,
      dryRun: false,
      run,
      now: () => new Date("2026-12-12T09:30:05Z"),
      log: quiet,
      tools: {},
    });
    expect(m?.ok).toBe(false);
    expect(m?.d1.error).toContain("sites");
    expect(readdirSync(join(root, "d1"))).toHaveLength(4);
    expect(m?.retention).toEqual({ exports: [], changed: [] });
  });

  it("records rclone's failure", () => {
    const folder = temp();
    const { run } = fakeTools({
      export: (out) => (writeFileSync(out, fixture), 0),
      sync: () => 7,
    });
    const m = backupCopy({
      copy,
      credentials: CREDS,
      folder,
      keepDays: 90,
      skipUploads: false,
      dryRun: false,
      run,
      log: quiet,
      tools: {},
    });
    expect(m).toMatchObject({ ok: false, r2: { ok: false, rcloneExit: 7 } });
  });

  it("changes nothing on a dry run, and shows no secret", () => {
    const folder = temp();
    const { run, calls } = fakeTools({});
    const lines: string[] = [];
    expect(
      backupCopy({
        copy,
        credentials: CREDS,
        folder,
        keepDays: 90,
        skipUploads: false,
        dryRun: true,
        run,
        log: (l) => lines.push(l),
        tools: {},
      }),
    ).toBeNull();
    expect(calls).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
    const text = lines.join("\n");
    expect(text).toContain("d1 export siteflyte-acme --remote");
    expect(text).toContain("rclone sync siteflyter2:siteflyte-acme-files");
    expect(text).not.toMatch(/SECRETEXAMPLE|AKIDEXAMPLE/);
  });
});

describe("restoreCopy", () => {
  const target = {
    file: "wrangler.staging.jsonc",
    database: "siteflyte-staging",
    bucket: "siteflyte-staging-files",
    domain: "staging.example.com",
  };

  function backupFolder() {
    const folder = temp();
    const root = join(folder, "acme");
    mkdirSync(join(root, "d1"), { recursive: true });
    mkdirSync(join(root, "r2", "current"), { recursive: true });
    writeFileSync(join(root, "d1", "20261211T090000Z.sql"), fixture);
    writeFileSync(join(root, "d1", "20261212T090000Z.sql"), fixture);
    writeFileSync(
      join(root, "manifest-20261212T090000Z.json"),
      JSON.stringify({
        bucket: "siteflyte-acme-files",
        database: "siteflyte-acme",
        r2: { current: { count: 4, bytes: 40 } },
      }),
    );
    return { folder, current: join(root, "r2", "current") };
  }

  function world({
    sites = 0,
    bucketBefore = { count: 0, bytes: 0 },
    loaded = true,
  } = {}) {
    const { folder, current } = backupFolder();
    const plan = restoreSql(fixture);
    let restored = false;
    let sqlSeen = "";
    const tools = fakeTools({
      query: (sql) => {
        if (sql === "SELECT COUNT(*) AS n FROM sites") return [{ n: sites }];
        if (sql.startsWith("SELECT name FROM d1_migrations"))
          return plan.migrations.map((name) => ({ name }));
        return [loaded ? plan.rows : { ...plan.rows, sites: 0 }];
      },
      file: (path) => (
        (sqlSeen = readFileSync(path, "utf8")),
        (restored = true),
        0
      ),
      copy: () => 0,
      sizes: {
        [current]: { count: 4, bytes: 40 },
        "siteflyter2:siteflyte-staging-files": bucketBefore,
      },
    });
    // After the copy, the bucket holds what the backup has.
    const run: Run = (tool, args, opts) => {
      if (
        restored &&
        tool === "rclone" &&
        args[0] === "size" &&
        args[1].startsWith("siteflyter2:")
      ) {
        tools.calls.push({ tool, args });
        return { status: 0, out: '{"count":4,"bytes":40}' };
      }
      return tools.run(tool, args, opts);
    };
    return { folder, run, calls: tools.calls, sql: () => sqlSeen };
  }

  it("loads the newest export and the files into an empty copy, then checks them", async () => {
    const w = world();
    const lines: string[] = [];
    const r = await restoreCopy({
      name: "acme",
      into: "staging",
      folder: w.folder,
      at: null,
      target,
      credentials: CREDS,
      run: w.run,
      confirm: async () => true,
      log: (l) => lines.push(l),
    });
    expect(r).toEqual({ ok: true, problems: [] });
    expect(w.sql()).toBe(restoreSql(fixture).sql);
    expect(
      w.calls.map(
        (c) => `${c.tool} ${c.args[0] === "d1" ? c.args[1] : c.args[0]}`,
      ),
    ).toEqual([
      "wrangler execute", // sites in the target
      "wrangler execute", // its migrations
      "rclone size", // its bucket
      "rclone size", // the backup's files
      "wrangler execute", // load (--file)
      "rclone copy",
      "rclone size",
      "wrangler execute", // row counts
    ]);
    expect(lines.join("\n")).toContain("https://staging.example.com");
  });

  it("refuses a target that has sites or files, and changes nothing", async () => {
    for (const w of [
      world({ sites: 2 }),
      world({ bucketBefore: { count: 9, bytes: 90 } }),
    ]) {
      await expect(
        restoreCopy({
          name: "acme",
          into: "staging",
          folder: w.folder,
          at: null,
          target,
          credentials: CREDS,
          run: w.run,
          confirm: async () => true,
          log: quiet,
        }),
      ).rejects.toThrow("Not restoring into staging");
      expect(
        w.calls.some((c) => c.args.includes("--file") || c.args[0] === "copy"),
      ).toBe(false);
    }
  });

  it("refuses the bucket the backup came from", async () => {
    const w = world();
    await expect(
      restoreCopy({
        name: "acme",
        into: "staging",
        folder: w.folder,
        at: null,
        target: { ...target, bucket: "siteflyte-acme-files" },
        credentials: CREDS,
        run: w.run,
        confirm: async () => true,
        log: quiet,
      }),
    ).rejects.toThrow("bucket the backup was taken from");
  });

  it("does nothing when not confirmed", async () => {
    const w = world();
    const r = await restoreCopy({
      name: "acme",
      into: "staging",
      folder: w.folder,
      at: "20261211T090000Z",
      target,
      credentials: CREDS,
      run: w.run,
      confirm: async () => false,
      log: quiet,
    });
    expect(r.ok).toBe(false);
    expect(
      w.calls.some((c) => c.args.includes("--file") || c.args[0] === "copy"),
    ).toBe(false);
  });

  it("reports counts that do not match", async () => {
    const w = world({ loaded: false });
    const r = await restoreCopy({
      name: "acme",
      into: "staging",
      folder: w.folder,
      at: null,
      target,
      credentials: CREDS,
      run: w.run,
      confirm: async () => true,
      log: quiet,
    });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain(
      "Table sites: 0 rows, the export has 2",
    );
  });
});
