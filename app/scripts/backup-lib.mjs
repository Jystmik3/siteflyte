// The off-site backup and restore commands (copy-backup.mjs, copy-restore.mjs): the parts that
// only work on text, names and dates, so the tests can run all of it
// (src/server/backupCommand.test.ts). Nothing here runs a command or touches the network.
//
// A backup folder looks like this:
//   <folder>/<name>/d1/<stamp>.sql            one database export per run (wrangler d1 export)
//   <folder>/<name>/r2/current/...            a mirror of the copy's file bucket (rclone sync)
//   <folder>/<name>/r2/changed/<stamp>/...    files that were deleted or replaced in the bucket
//                                             since the run before; kept for --keep-days
//   <folder>/<name>/manifest-<stamp>.json     what each run did
// A stamp is the UTC start time of a run: 20261212T093000Z.
import { join } from "node:path";
import { parseArgs, stripJsonc } from "./copy-lib.mjs";

const NAME = /^[a-z][a-z0-9-]{0,29}$/;
const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const DAY = 86_400_000;

/** The rclone remote the commands define for themselves, only in rclone's environment. */
export const REMOTE = "siteflyter2";
const REMOTE_ENV = `RCLONE_CONFIG_${REMOTE.toUpperCase()}_`;

/** A copy's short name, or a plain error. */
export function checkCopyName(name, label = "The copy's name") {
  if (typeof name !== "string" || !NAME.test(name) || name.endsWith("-"))
    throw new Error(
      `${label} must be a copy name such as acme (lowercase letters, digits and dashes)`,
    );
  return name;
}

/** "20261212T093000Z" for that instant (UTC, to the second). */
export function stamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

/** The instant of a stamp; null for anything that is not one. */
export function stampDate(text) {
  const m = STAMP.exec(String(text ?? ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return stamp(d) === text ? d : null;
}

export const BACKUP_USAGE =
  "Usage: pnpm copy:backup <name> | --all  --to <folder>  [--keep-days 90] [--skip-uploads] [--dry-run]";
export const RESTORE_USAGE =
  "Usage: pnpm copy:restore <name> --from <folder> --into <other copy>  [--at <stamp>] [--yes]";

/** The backup command's options. Throws, in plain words, on anything wrong. */
export function parseBackupArgs(argv) {
  const { args, opts } = parseArgs(argv, {
    values: ["to", "keep-days"],
    flags: ["all", "skip-uploads", "dry-run"],
  });
  if (opts.all ? args.length !== 0 : args.length !== 1)
    throw new Error(BACKUP_USAGE);
  if (!opts.all) checkCopyName(args[0]);
  if (typeof opts.to !== "string" || !opts.to.trim())
    throw new Error(
      `--to <folder> is needed: where the backups go.\n${BACKUP_USAGE}`,
    );
  const keep = opts["keep-days"] ?? "90";
  if (!/^\d{1,4}$/.test(String(keep)) || Number(keep) < 1)
    throw new Error("--keep-days must be a whole number of days, 1 or more");
  return {
    all: opts.all === true,
    name: opts.all ? null : args[0],
    to: opts.to,
    keepDays: Number(keep),
    skipUploads: opts["skip-uploads"] === true,
    dryRun: opts["dry-run"] === true,
  };
}

/** The restore command's options. Refuses a restore into the copy the backup is of. */
export function parseRestoreArgs(argv) {
  const { args, opts } = parseArgs(argv, {
    values: ["from", "into", "at"],
    flags: ["yes"],
  });
  if (args.length !== 1) throw new Error(RESTORE_USAGE);
  const name = checkCopyName(args[0]);
  if (typeof opts.from !== "string" || !opts.from.trim())
    throw new Error(
      `--from <folder> is needed: the folder the backups are in.\n${RESTORE_USAGE}`,
    );
  if (typeof opts.into !== "string")
    throw new Error(`--into <other copy> is needed.\n${RESTORE_USAGE}`);
  const into = checkCopyName(opts.into, "--into");
  if (into === name)
    throw new Error(
      `A backup of ${name} is never restored into ${name} itself. Restore it into another copy you made for this (pnpm copy:new), check it there, and move what you need by hand.`,
    );
  if (opts.at !== undefined && !stampDate(opts.at))
    throw new Error(
      "--at must be a backup's stamp, for example 20261212T093000Z (the name of a file in d1/)",
    );
  return {
    name,
    from: opts.from,
    into,
    at: opts.at ?? null,
    yes: opts.yes === true,
  };
}

/** Every path of one run's backup. */
export function backupPaths(folder, name, runStamp) {
  const root = join(folder, name);
  return {
    root,
    d1Dir: join(root, "d1"),
    d1File: join(root, "d1", `${runStamp}.sql`),
    current: join(root, "r2", "current"),
    changedRoot: join(root, "r2", "changed"),
    changed: join(root, "r2", "changed", runStamp),
    manifest: join(root, `manifest-${runStamp}.json`),
  };
}

/** The D1 export to restore from a list of file names in d1/: the newest, or the one --at names. */
export function pickExport(files, at = null) {
  const exports = files
    .filter((f) => f.endsWith(".sql") && stampDate(f.slice(0, -4)))
    .sort();
  if (!exports.length)
    throw new Error(
      "There is no database export (d1/<stamp>.sql) in this backup.",
    );
  if (!at) return exports[exports.length - 1];
  if (!exports.includes(`${at}.sql`))
    throw new Error(
      `There is no export ${at} in this backup. The ones there: ${exports.map((f) => f.slice(0, -4)).join(", ")}`,
    );
  return `${at}.sql`;
}

/**
 * What the retention rule removes: D1 exports and changed/<stamp> folders older than keepDays,
 * but never one of the `keepExports` newest exports. Names that are not stamps are left alone.
 */
export function selectExpired({
  exports,
  changed,
  now,
  keepDays,
  keepExports = 3,
}) {
  const cutoff = now.getTime() - keepDays * DAY;
  const old = (s) => {
    const d = stampDate(s);
    return d !== null && d.getTime() < cutoff;
  };
  const dated = exports
    .filter((f) => f.endsWith(".sql") && stampDate(f.slice(0, -4)))
    .sort()
    .reverse();
  return {
    exports: dated
      .slice(keepExports)
      .filter((f) => old(f.slice(0, -4)))
      .sort(),
    changed: changed.filter(old).sort(),
  };
}

/** Whether a D1 export looks whole: not empty, and it creates the sites table. */
export function checkExport(text) {
  if (!text || !String(text).trim()) return "The export file is empty.";
  if (
    !/CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?[`"'[]?sites[`"'\]]?\s*\(/i.test(
      text,
    )
  )
    return "The export has no CREATE TABLE for sites, so it is not a whole SiteFlyte database.";
  return null;
}

/** The account id from a copy's config file, when it has one. */
export function accountIdFromConfig(text) {
  try {
    const id = JSON.parse(stripJsonc(String(text))).account_id;
    return typeof id === "string" && /^[0-9a-f]{32}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * The R2 credentials, from the environment (and the account id from the copy's config if it is
 * not set there). Throws naming what is missing, never showing a value.
 */
export function r2Credentials(env, configAccountId = null) {
  const accountId = (env.CLOUDFLARE_ACCOUNT_ID || configAccountId || "").trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY || "").trim();
  const missing = [
    !accessKeyId && "R2_ACCESS_KEY_ID",
    !secretAccessKey && "R2_SECRET_ACCESS_KEY",
    !accountId && "CLOUDFLARE_ACCOUNT_ID",
  ].filter(Boolean);
  if (missing.length)
    throw new Error(
      `Set ${missing.join(", ")} in the environment first (README, "Backups": an R2 API token and the account id).`,
    );
  if (!/^[0-9a-f]{32}$/i.test(accountId))
    throw new Error(
      "CLOUDFLARE_ACCOUNT_ID is not an account id (32 letters and digits, from the Cloudflare dashboard).",
    );
  return { accountId, accessKeyId, secretAccessKey };
}

/** rclone's whole setup for the R2 remote, as environment variables: nothing on disk or on the command line. */
export function rcloneEnv({ accountId, accessKeyId, secretAccessKey }) {
  return {
    [`${REMOTE_ENV}TYPE`]: "s3",
    [`${REMOTE_ENV}PROVIDER`]: "Cloudflare",
    [`${REMOTE_ENV}ACCESS_KEY_ID`]: accessKeyId,
    [`${REMOTE_ENV}SECRET_ACCESS_KEY`]: secretAccessKey,
    [`${REMOTE_ENV}ENDPOINT`]: `https://${accountId}.r2.cloudflarestorage.com`,
    [`${REMOTE_ENV}REGION`]: "auto",
    [`${REMOTE_ENV}ACL`]: "private",
    // A token limited to objects cannot create or check buckets; the bucket is always there.
    [`${REMOTE_ENV}NO_CHECK_BUCKET`]: "true",
  };
}

/** The environment for showing: secrets replaced. */
export function maskEnv(env) {
  return Object.fromEntries(
    Object.entries(env).map(([k, v]) => [
      k,
      /SECRET|ACCESS_KEY_ID|TOKEN/.test(k) ? "(hidden)" : v,
    ]),
  );
}

// ---------- the command lines (argument lists; nothing goes through a shell)

export const wranglerExportArgs = ({ database, config, output }) => [
  "d1",
  "export",
  database,
  "--remote",
  "--config",
  config,
  "--output",
  output,
  "--skip-confirmation",
];

export const wranglerFileArgs = ({ config, file }) => [
  "d1",
  "execute",
  "DB",
  "--remote",
  "--config",
  config,
  "--file",
  file,
  "--yes",
];

export const wranglerQueryArgs = ({ config, sql }) => [
  "d1",
  "execute",
  "DB",
  "--remote",
  "--json",
  "--config",
  config,
  "--command",
  sql,
];

const TRANSFER = [
  "--checksum",
  "--transfers",
  "8",
  "--checkers",
  "16",
  "--fast-list",
  "--stats",
  "30s",
  "--stats-one-line",
];

/** Mirror the bucket into current/, moving what was deleted or replaced into changed/<stamp>/. */
export function rcloneSyncArgs({ bucket, current, changed, skipUploads }) {
  return [
    "sync",
    `${REMOTE}:${bucket}`,
    current,
    "--backup-dir",
    changed,
    ...TRANSFER,
    ...(skipUploads ? ["--exclude", "sites/*/jobs/**"] : []),
  ];
}

/** Copy current/ into the target bucket. Never sync: nothing in the bucket is deleted. */
export function rcloneCopyArgs({ current, bucket }) {
  return ["copy", current, `${REMOTE}:${bucket}`, ...TRANSFER];
}

export const rcloneSizeArgs = (where) => ["size", where, "--json"];
export const bucketPath = (bucket) => `${REMOTE}:${bucket}`;

/** { count, bytes } from `rclone size --json`. */
export function parseRcloneSize(text) {
  const t = String(text);
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  try {
    const j = JSON.parse(t.slice(start, end + 1));
    if (Number.isFinite(j.count) && Number.isFinite(j.bytes))
      return { count: j.count, bytes: j.bytes };
  } catch {
    /* fall through */
  }
  throw new Error("rclone did not report a size");
}

export const RCLONE_INSTALL = `rclone was not found. Install it, open a new terminal, and run this again:
  Windows:  winget install Rclone.Rclone     (or: scoop install rclone, or: choco install rclone)
  macOS:    brew install rclone
  Linux:    sudo apt install rclone          (or: curl https://rclone.org/install.sh | sudo bash)
Check with: rclone version`;

// ---------- SQL

/**
 * The statements of an SQL text, split on semicolons outside quotes and comments. A CREATE
 * TRIGGER runs on to its END.
 */
export function splitSql(text) {
  const s = String(text);
  const out = [];
  let start = 0;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"' || c === "`") {
      i++;
      while (i < s.length) {
        if (s[i] === c) {
          if (s[i + 1] === c) i += 2;
          else {
            i++;
            break;
          }
        } else i++;
      }
      continue;
    }
    if (c === "[") {
      const end = s.indexOf("]", i);
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (c === "-" && s[i + 1] === "-") {
      const end = s.indexOf("\n", i);
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end < 0 ? s.length : end + 2;
      continue;
    }
    if (c === ";") {
      const stmt = s.slice(start, i).trim();
      if (
        !(
          /^CREATE\s+(TEMP\w*\s+)?TRIGGER\b/i.test(bare(stmt)) &&
          !/\bEND$/i.test(stmt)
        )
      ) {
        if (bare(stmt)) out.push(stmt);
        start = i + 1;
      }
    }
    i++;
  }
  const tail = s.slice(start).trim();
  if (bare(tail)) out.push(tail);
  return out;
}

/** The statement without leading comments and space. */
function bare(stmt) {
  let t = stmt;
  for (;;) {
    const before = t;
    t = t
      .replace(/^\s+/, "")
      .replace(/^--[^\n]*(\n|$)/, "")
      .replace(/^\/\*[\s\S]*?\*\//, "");
    if (t === before) return t;
  }
}

const IDENT =
  /^("(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]|'(?:[^']|'')+'|[A-Za-z_][\w$]*)/;

function unquote(id) {
  const q = id[0];
  if (q === '"' || q === "`" || q === "'")
    return id.slice(1, -1).replaceAll(q + q, q);
  if (q === "[") return id.slice(1, -1);
  return id;
}

/** Top-level comma-separated parts of a parenthesized list starting at s[open] === "(". */
function parenList(s, open) {
  const parts = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === "`") {
      i++;
      while (i < s.length && !(s[i] === c && s[i + 1] !== c))
        i += s[i] === c ? 2 : 1;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) {
        parts.push(s.slice(from, i).trim());
        return { parts, end: i + 1 };
      }
    } else if (c === "," && depth === 1) {
      parts.push(s.slice(from, i).trim());
      from = i + 1;
    }
  }
  throw new Error("An INSERT in the export is cut off.");
}

/** A value as written in an INSERT: a plain string for '...' literals, else the text itself. */
function literal(v) {
  return /^'(?:[^']|'')*'$/.test(v) ? v.slice(1, -1).replaceAll("''", "'") : v;
}

/** { table, columns, rows } of an INSERT statement (rows hold the values as written). */
export function parseInsert(stmt) {
  const t = bare(stmt);
  const head = /^INSERT\s+(?:OR\s+\w+\s+)?INTO\s+/i.exec(t);
  if (!head) throw new Error("not an INSERT");
  let rest = t.slice(head[0].length);
  const id = IDENT.exec(rest);
  if (!id) throw new Error("An INSERT in the export has no table name.");
  const table = unquote(id[0]);
  let at = head[0].length + id[0].length;
  while (/\s/.test(t[at])) at++;
  let columns = [];
  if (t[at] === "(") {
    const list = parenList(t, at);
    columns = list.parts.map(unquote);
    at = list.end;
  }
  rest = t.slice(at);
  const values = /^\s*VALUES\s*/i.exec(rest);
  if (!values)
    throw new Error(`The INSERT into ${table} is not INSERT ... VALUES.`);
  at += values[0].length;
  const rows = [];
  for (;;) {
    while (/\s/.test(t[at])) at++;
    if (t[at] !== "(") break;
    const list = parenList(t, at);
    rows.push(list.parts);
    at = list.end;
    while (/\s/.test(t[at])) at++;
    if (t[at] === ",") at++;
    else break;
  }
  return { table, columns, rows };
}

const internal = (table) =>
  /^(sqlite_|_cf_)/i.test(table) || table === "d1_migrations";
const qid = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * Turns a `wrangler d1 export` into SQL that loads its rows into another copy's database.
 *
 * The export holds the schema (CREATE TABLE/INDEX, as the tables are in the source) and one
 * INSERT per row, plus the source's own d1_migrations rows and sqlite_sequence. The target copy
 * already has the schema from its own migrations (copy:new deploys, and deploying applies
 * them), so the export cannot be run as it is: its CREATE TABLE statements for drizzle's
 * `backquoted` tables would fail on tables that exist. So:
 *   - every CREATE (table, index, trigger, view) and ANALYZE is dropped: the target's schema stays;
 *   - d1_migrations and sqlite_sequence rows are dropped: the target keeps its own record of
 *     which migrations it has (the caller checks that it has every one the source had);
 *   - every table the export has is emptied first, so rows the new copy made for itself (its
 *     first owner, sign-in codes) give way to the backup's, then the rows go in, with their
 *     column names, so a target on newer code (more columns, with defaults) takes them.
 * Returns the SQL, the rows per table, and the source's migration names.
 */
export function restoreSql(exportText) {
  const created = [];
  const inserts = [];
  const rows = new Map();
  const migrations = [];
  for (const stmt of splitSql(exportText)) {
    const t = bare(stmt);
    if (/^PRAGMA\s+defer_foreign_keys\b/i.test(t)) continue;
    if (/^CREATE\s+TABLE\b/i.test(t)) {
      const m = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(t);
      const id = IDENT.exec(t.slice(m[0].length));
      if (id && !internal(unquote(id[0]))) created.push(unquote(id[0]));
      continue;
    }
    if (/^(CREATE|ANALYZE)\b/i.test(t)) continue;
    if (/^DELETE\s+FROM\s+["`[]?sqlite_sequence/i.test(t)) continue;
    if (/^(BEGIN|COMMIT|END)(\s+TRANSACTION)?$/i.test(t)) continue;
    if (/^INSERT\b/i.test(t)) {
      const ins = parseInsert(t);
      if (ins.table === "d1_migrations") {
        const col = ins.columns.indexOf("name");
        for (const r of ins.rows)
          if (col >= 0 && r[col]) migrations.push(literal(r[col]));
        continue;
      }
      if (internal(ins.table)) continue;
      if (!ins.columns.length)
        throw new Error(
          `An INSERT into ${ins.table} has no column names; this restore needs them.`,
        );
      rows.set(ins.table, (rows.get(ins.table) ?? 0) + ins.rows.length);
      inserts.push(t);
      continue;
    }
    throw new Error(
      `The export has a statement this restore does not know: ${t.split(/\s+/).slice(0, 2).join(" ")} ...`,
    );
  }
  const tables = [...new Set([...created, ...rows.keys()])];
  for (const t of tables) if (!rows.has(t)) rows.set(t, 0);
  const sql = [
    "PRAGMA defer_foreign_keys=TRUE;",
    ...[...tables].reverse().map((t) => `DELETE FROM ${qid(t)};`),
    ...inserts.map((s) => `${s};`),
    "",
  ].join("\n");
  return {
    sql,
    rows: Object.fromEntries([...rows].sort(([a], [b]) => a.localeCompare(b))),
    migrations,
  };
}

/**
 * One query that counts the rows of each table, as one row with a column per table. (Not a
 * UNION ALL: D1 allows only a few terms in a compound SELECT.)
 */
export function countRowsSql(tables) {
  if (!tables.length) throw new Error("no tables to count");
  return `SELECT ${tables.map((t) => `(SELECT COUNT(*) FROM ${qid(t)}) AS ${qid(t)}`).join(", ")}`;
}

/** The tables whose row count differs, from countRowsSql's row: [{ table, expected, found }]. */
export function compareCounts(expected, row) {
  const got = Object.fromEntries(
    Object.entries(row ?? {}).map(([t, n]) => [t, Number(n)]),
  );
  return Object.entries(expected)
    .filter(([t, n]) => got[t] !== n)
    .map(([table, n]) => ({ table, expected: n, found: got[table] ?? null }));
}

/**
 * Why a restore must not go ahead, or null. A restore only ever goes into a copy that holds
 * nothing yet: no sites in its database and no files in its bucket.
 */
export function restoreRefusal({
  name,
  into,
  source,
  target,
  sites,
  bucket,
  missingMigrations,
}) {
  const why = [];
  if (name === into) why.push(`${into} is the copy the backup is of.`);
  if (source?.bucket && source.bucket === target.bucket)
    why.push(
      `${into}'s bucket ${target.bucket} is the bucket the backup was taken from.`,
    );
  if (source?.database && source.database === target.database)
    why.push(
      `${into}'s database ${target.database} is the database the backup was taken from.`,
    );
  if (sites === null)
    why.push(
      `${into}'s database has no sites table: deploy the copy first (pnpm copy:update ${into}).`,
    );
  else if (sites > 0)
    why.push(
      `${into}'s database already has ${sites} site${sites === 1 ? "" : "s"}.`,
    );
  if (bucket.count > 0)
    why.push(
      `${into}'s bucket ${target.bucket} already holds ${bucket.count} file${bucket.count === 1 ? "" : "s"} (${bytes(bucket.bytes)}).`,
    );
  if (missingMigrations.length)
    why.push(
      `${into} is on older code than the backup (it lacks ${missingMigrations.length} database migration${missingMigrations.length === 1 ? "" : "s"}, the newest ${missingMigrations[missingMigrations.length - 1]}): run pnpm copy:update ${into} first.`,
    );
  return why.length
    ? `Not restoring into ${into}:\n  - ${why.join("\n  - ")}`
    : null;
}

/** The migrations the source had that the target does not. */
export function missingMigrations(source, target) {
  const have = new Set(target);
  return source.filter((m) => !have.has(m)).sort();
}

/** "1.2 GB" */
export function bytes(n) {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let v = Number(n) || 0;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return u === 0 ? `${v} bytes` : `${v.toFixed(1)} ${units[u]}`;
}

/** The manifest written after each run. Paths are relative to <folder>/<name>, with forward slashes. */
export function buildManifest({
  copy,
  bucket,
  database,
  runStamp,
  started,
  finished,
  keepDays,
  skipUploads,
  d1,
  r2,
  retention,
  tools,
}) {
  return {
    format: 1,
    copy,
    bucket,
    database,
    stamp: runStamp,
    started: started.toISOString(),
    finished: finished.toISOString(),
    ok: Boolean(d1.ok && r2.ok),
    keepDays,
    d1: {
      ok: Boolean(d1.ok),
      file: d1.ok ? `d1/${runStamp}.sql` : null,
      bytes: d1.bytes ?? 0,
      error: d1.error ?? null,
    },
    r2: {
      ok: Boolean(r2.ok),
      rcloneExit: r2.exit ?? null,
      skipUploads,
      current: r2.current ?? null,
      movedToChanged: r2.moved ?? 0,
      changedFolder: r2.moved ? `r2/changed/${runStamp}` : null,
      error: r2.error ?? null,
    },
    retention: retention ?? { exports: [], changed: [] },
    tools,
  };
}

/** A few plain lines about one run. */
export function summaryLines(m) {
  const lines = [
    `${m.copy}: ${m.ok ? "backed up" : "BACKUP FAILED"} (${m.stamp})`,
  ];
  lines.push(
    m.d1.ok
      ? `    database  ${m.database}: ${m.d1.file}, ${bytes(m.d1.bytes)}`
      : `    database  ${m.database}: failed: ${m.d1.error}`,
  );
  lines.push(
    m.r2.ok
      ? `    files     ${m.bucket}: ${m.r2.current.count} files, ${bytes(m.r2.current.bytes)} in r2/current${m.r2.skipUploads ? " (raw uploads skipped)" : ""}; ${m.r2.movedToChanged} deleted or replaced since last time, kept in r2/changed`
      : `    files     ${m.bucket}: failed: ${m.r2.error}`,
  );
  const gone = m.retention.exports.length + m.retention.changed.length;
  if (gone)
    lines.push(
      `    removed   ${m.retention.exports.length} export(s) and ${m.retention.changed.length} changed folder(s) older than ${m.keepDays} days`,
    );
  return lines;
}
