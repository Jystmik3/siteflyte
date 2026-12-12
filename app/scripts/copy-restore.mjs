// Restores a backup made by copy:backup into ANOTHER copy that holds nothing yet: to test the
// backups, or to bring a lost copy back on a fresh one. See README, "Backups".
//
//   pnpm copy:restore <name> --from <folder> --into <other copy> [--at <stamp>] [--yes]
//
//   <name>      the copy the backup is of (its folder is <folder>/<name>)
//   --into      the copy to restore into: already made with copy:new and deployed, with no
//               sites in its database and no files in its bucket. Never <name> itself.
//   --at        which database export (a stamp from d1/); default the newest. The files are
//               always the newest mirror (r2/current).
//   --yes       do not ask; otherwise the plan is shown and the copy's name must be typed.
//
// Needs rclone and, in the environment, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY for a token
// that can read and write the target's bucket, and CLOUDFLARE_ACCOUNT_ID.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  accountIdFromConfig,
  bucketPath,
  bytes,
  checkExport,
  compareCounts,
  countRowsSql,
  missingMigrations,
  parseRcloneSize,
  parseRestoreArgs,
  pickExport,
  r2Credentials,
  RCLONE_INSTALL,
  rcloneCopyArgs,
  rcloneEnv,
  rcloneSizeArgs,
  restoreRefusal,
  restoreSql,
  wranglerFileArgs,
  wranglerQueryArgs,
} from "./backup-lib.mjs";
import { spawnTool, toolVersion } from "./copy-backup.mjs";
import { readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop } from "./copy-run.mjs";
import { rowsFromWrangler } from "./sites-lib.mjs";

/** Rows from a query on the target's database; throws with Wrangler's words. */
function query(run, config, sql) {
  const r = run("wrangler", wranglerQueryArgs({ config, sql }));
  if (r.status !== 0) {
    const said = /"text":\s*"([^"]+)"/.exec(r.out)?.[1];
    throw new Error(
      said ??
        (r.out.trim().split("\n").slice(-3).join(" ").slice(0, 300) ||
          "no answer"),
    );
  }
  return rowsFromWrangler(r.out);
}

function size(run, env, where) {
  const r = run("rclone", rcloneSizeArgs(where), { env });
  if (r.status !== 0)
    throw new Error(
      `rclone could not list ${where}: ${r.out.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`,
    );
  return parseRcloneSize(r.out);
}

/** The newest manifest of a backup, or null. */
function latestManifest(root) {
  const m = readdirSync(root)
    .filter((f) => /^manifest-\d{8}T\d{6}Z\.json$/.test(f))
    .sort()
    .pop();
  if (!m) return null;
  try {
    return JSON.parse(readFileSync(join(root, m), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Restores <name>'s backup from `folder` into the copy `target` ({ file, ...readCopyConfig }).
 * `confirm(plan)` returns true to go ahead. Returns { ok, problems }.
 */
export async function restoreCopy({
  name,
  into,
  folder,
  at,
  target,
  credentials,
  run,
  confirm,
  log = console.log,
}) {
  const root = join(folder, name);
  if (!existsSync(root))
    throw new Error(
      `There is no backup of ${name} in ${folder} (no folder ${root}).`,
    );
  const current = join(root, "r2", "current");
  if (!existsSync(current))
    throw new Error(`The backup has no files folder (${current}).`);
  const exportFile = pickExport(
    existsSync(join(root, "d1")) ? readdirSync(join(root, "d1")) : [],
    at,
  );
  const exportText = readFileSync(join(root, "d1", exportFile), "utf8");
  const bad = checkExport(exportText);
  if (bad) throw new Error(`${exportFile}: ${bad}`);
  const plan = restoreSql(exportText);
  const manifest = latestManifest(root);
  const env = rcloneEnv(credentials);

  // What is in the target now. A restore only goes into a copy that holds nothing yet.
  let sites;
  try {
    sites = Number(
      query(run, target.file, "SELECT COUNT(*) AS n FROM sites")[0]?.n ?? 0,
    );
  } catch (e) {
    if (!/no such table/i.test(e.message))
      throw new Error(`${into}'s database could not be read: ${e.message}`);
    sites = null;
  }
  const applied =
    sites === null
      ? []
      : query(run, target.file, "SELECT name FROM d1_migrations").map((r) =>
          String(r.name),
        );
  const bucket = size(run, env, bucketPath(target.bucket));
  const refusal = restoreRefusal({
    name,
    into,
    source: manifest
      ? { bucket: manifest.bucket, database: manifest.database }
      : null,
    target,
    sites,
    bucket,
    missingMigrations: missingMigrations(plan.migrations, applied),
  });
  if (refusal) throw new Error(refusal);
  const files = size(run, env, current);

  const totalRows = Object.values(plan.rows).reduce((a, b) => a + b, 0);
  log(
    `Restore plan: backup of ${name} into ${into}${target.domain ? ` (https://${target.domain})` : ""}`,
  );
  log(
    `  1. Database ${target.database}: empty these tables, then load ${totalRows} rows from ${exportFile}:`,
  );
  log(
    `     ${Object.entries(plan.rows)
      .map(([t, n]) => `${t} ${n}`)
      .join(", ")}`,
  );
  log(
    `     The rows ${into} made for itself (its first owner, sign-in codes) are replaced: afterwards`,
  );
  log(
    `     you sign in to ${into} with an account from the backup. Its schema stays as it is.`,
  );
  log(
    `  2. Bucket ${target.bucket}: copy ${files.count} files, ${bytes(files.bytes)}, from r2/current`,
  );
  if (at)
    log(`     (the files are the newest mirror; the database is from ${at})`);
  if (
    manifest?.r2?.current &&
    (manifest.r2.current.count !== files.count ||
      manifest.r2.current.bytes !== files.bytes)
  )
    log(
      `     Note: the last manifest says ${manifest.r2.current.count} files, ${bytes(manifest.r2.current.bytes)}; the folder holds what is listed above.`,
    );
  log(`  3. Check row counts and file count and size against the backup.`);
  if (!(await confirm())) {
    log("Not restored.");
    return { ok: false, problems: ["not confirmed"] };
  }

  // 1. The database, from a cleaned copy of the export in a temporary folder.
  const tmp = mkdtempSync(join(tmpdir(), "siteflyte-restore-"));
  try {
    const sqlFile = join(tmp, "restore.sql");
    writeFileSync(sqlFile, plan.sql);
    log(
      `\nLoading the database (Cloudflare runs the file as one piece: if it fails, nothing is changed)`,
    );
    const r = run(
      "wrangler",
      wranglerFileArgs({ config: target.file, file: sqlFile }),
      { show: true },
    );
    if (r.status !== 0)
      throw new Error(
        `Loading the database failed (wrangler ended with code ${r.status}). Nothing was copied to the bucket.`,
      );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 2. The files.
  log(`\nCopying the files into ${target.bucket}`);
  const c = run("rclone", rcloneCopyArgs({ current, bucket: target.bucket }), {
    env,
    show: true,
  });
  const problems = [];
  if (c.status !== 0)
    problems.push(
      `rclone copy ended with code ${c.status}, after the database was loaded. Empty ${into} (README, "Backups") and run the restore again.`,
    );

  // 3. Checks.
  const now = size(run, env, bucketPath(target.bucket));
  if (now.count !== files.count || now.bytes !== files.bytes)
    problems.push(
      `The bucket holds ${now.count} files, ${bytes(now.bytes)}; the backup has ${files.count} files, ${bytes(files.bytes)}.`,
    );
  const tables = Object.keys(plan.rows);
  const diff = compareCounts(
    plan.rows,
    query(run, target.file, countRowsSql(tables))[0],
  );
  for (const d of diff)
    problems.push(
      `Table ${d.table}: ${d.found ?? "no"} rows, the export has ${d.expected}.`,
    );

  log("");
  if (problems.length)
    log(`Restored with problems:\n  - ${problems.join("\n  - ")}`);
  else
    log(
      `Restored. ${tables.length} tables match the export's row counts; ${now.count} files, ${bytes(now.bytes)}, match the backup.`,
    );
  if (target.domain)
    log(
      `Open https://${target.domain} and check by eye: a few sites, their flights, photos, plans, markups and share links.`,
    );
  return { ok: problems.length === 0, problems };
}

async function main() {
  let o;
  try {
    o = parseRestoreArgs(process.argv.slice(2));
  } catch (e) {
    stop(e.message);
  }
  const file = `wrangler.${o.into}.jsonc`;
  if (!existsSync(join(appDir, file)))
    stop(
      `No such copy: app/${file} does not exist. Make it first with pnpm copy:new ${o.into} ...`,
    );
  const text = readFileSync(join(appDir, file), "utf8");
  const target = { file, ...readCopyConfig(text) };
  let credentials;
  try {
    credentials = r2Credentials(process.env, accountIdFromConfig(text));
  } catch (e) {
    stop(e.message);
  }
  const run = spawnTool;
  if (!toolVersion(run, "rclone")) stop(RCLONE_INSTALL);
  needCloudflare();

  const confirm = async () => {
    if (o.yes) return true;
    if (!process.stdin.isTTY)
      stop(
        "Not restoring: there is nobody to confirm. Run it in a terminal, or add --yes.",
      );
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await rl.question(
      `\nType the name of the copy to restore into (${o.into}) to go ahead: `,
    );
    rl.close();
    return answer.trim() === o.into;
  };
  try {
    const r = await restoreCopy({
      name: o.name,
      into: o.into,
      folder: resolve(o.from),
      at: o.at,
      target,
      credentials,
      run,
      confirm,
    });
    if (!r.ok) process.exitCode = 1;
  } catch (e) {
    stop(e.message);
  }
}

const direct =
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(import.meta.url).toLowerCase();
if (direct) runCommand(main);
