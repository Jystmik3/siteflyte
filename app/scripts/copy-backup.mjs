// Backs up a copy to a folder outside Cloudflare: its database (a D1 export) and its file
// bucket (an rclone mirror). Run it every day; see README, "Backups".
//
//   pnpm copy:backup <name> --to <folder>    one copy (its config file is app/wrangler.<name>.jsonc)
//   pnpm copy:backup --all --to <folder>     every copy that has a config file here
//
//   --keep-days 90    how long exports and deleted/replaced files are kept (the 3 newest
//                     exports are always kept)
//   --skip-uploads    leave out raw flight uploads (sites/*/jobs/): large, and the pilot has them
//   --dry-run         show what would run, change nothing
//
// Needs rclone on PATH and, in the environment, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (an
// R2 token that can read the bucket) and CLOUDFLARE_ACCOUNT_ID. They go to rclone through its
// environment only: never on a command line, never written to disk.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupPaths,
  buildManifest,
  checkExport,
  accountIdFromConfig,
  maskEnv,
  parseBackupArgs,
  parseRcloneSize,
  r2Credentials,
  RCLONE_INSTALL,
  rcloneEnv,
  rcloneSizeArgs,
  rcloneSyncArgs,
  selectExpired,
  stamp,
  summaryLines,
  wranglerExportArgs,
} from "./backup-lib.mjs";
import { readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop } from "./copy-run.mjs";

const wranglerJs = () =>
  join(
    createRequire(import.meta.url).resolve("wrangler/package.json"),
    "..",
    "bin",
    "wrangler.js",
  );

/**
 * The one place a command is started. `tool` is "wrangler" or "rclone"; args are passed as a
 * list, never through a shell. `show` lets the output through to the terminal. Returns
 * { status, out } (status null when the program could not be started).
 */
export function spawnTool(tool, args, { env = {}, show = false } = {}) {
  const [cmd, list] =
    tool === "wrangler"
      ? [process.execPath, [wranglerJs(), ...args]]
      : [tool, args];
  const r = spawnSync(cmd, list, {
    cwd: appDir,
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: show ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: r.error ? null : r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
  };
}

/** The first line of `<tool> --version`, or null when it cannot be run. */
export function toolVersion(run, tool) {
  const r = run(tool, tool === "rclone" ? ["version"] : ["--version"]);
  return r.status === 0 ? r.out.trim().split("\n")[0].trim() : null;
}

/** Files under a folder (0 when it is not there). */
function countFiles(dir) {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true }))
    n += e.isDirectory() ? countFiles(join(dir, e.name)) : 1;
  return n;
}

const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

/**
 * Backs up one copy. `copy` is what readCopyConfig gives, plus `file` (its config file name).
 * Returns the manifest (ok false when a step failed); with dryRun, null.
 */
export function backupCopy({
  copy,
  credentials,
  folder,
  keepDays,
  skipUploads,
  dryRun,
  run,
  now = () => new Date(),
  log = console.log,
  tools,
}) {
  const started = now();
  const runStamp = stamp(started);
  const name = copy.file.slice("wrangler.".length, -".jsonc".length);
  const p = backupPaths(folder, name, runStamp);
  const env = rcloneEnv(credentials);
  const exportArgs = wranglerExportArgs({
    database: copy.database,
    config: copy.file,
    output: p.d1File,
  });
  const syncArgs = rcloneSyncArgs({
    bucket: copy.bucket,
    current: p.current,
    changed: p.changed,
    skipUploads,
  });

  if (dryRun) {
    const expired = selectExpired({
      exports: list(p.d1Dir),
      changed: list(p.changedRoot),
      now: started,
      keepDays,
    });
    log(`${name} (dry run, nothing is changed):`);
    log(`    wrangler ${exportArgs.join(" ")}`);
    log(`    rclone ${syncArgs.join(" ")}`);
    log(
      `    rclone's environment: ${Object.entries(maskEnv(env))
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")}`,
    );
    log(
      `    then remove ${expired.exports.length} export(s) and ${expired.changed.length} changed folder(s) older than ${keepDays} days${expired.exports.length + expired.changed.length ? `: ${[...expired.exports, ...expired.changed].join(", ")}` : ""}`,
    );
    log(`    and write ${p.manifest}`);
    return null;
  }

  mkdirSync(p.d1Dir, { recursive: true });
  mkdirSync(p.current, { recursive: true });

  // 1. The database.
  const d1 = { ok: false };
  log(`\n${name}: exporting database ${copy.database}`);
  const ex = run("wrangler", exportArgs, { show: true });
  if (ex.status !== 0)
    d1.error = `wrangler d1 export ended with code ${ex.status}`;
  else if (!existsSync(p.d1File)) d1.error = "wrangler wrote no export file";
  else {
    d1.error = checkExport(readFileSync(p.d1File, "utf8"));
    d1.bytes = statSync(p.d1File).size;
    d1.ok = !d1.error;
  }
  // A broken export is not kept: it would count as one of the newest exports.
  if (!d1.ok && existsSync(p.d1File)) rmSync(p.d1File);

  // 2. The files.
  const r2 = { ok: false };
  log(
    `${name}: mirroring bucket ${copy.bucket}${skipUploads ? " (without raw uploads)" : ""}`,
  );
  const sync = run("rclone", syncArgs, { env, show: true });
  r2.exit = sync.status;
  r2.moved = countFiles(p.changed);
  if (sync.status !== 0)
    r2.error = `rclone sync ended with code ${sync.status}`;
  const size = run("rclone", rcloneSizeArgs(p.current));
  try {
    r2.current = parseRcloneSize(size.out);
    r2.ok = sync.status === 0;
  } catch (e) {
    r2.error ??= e.message;
  }

  // 3. Retention, only after a run that worked.
  let retention = { exports: [], changed: [] };
  if (d1.ok && r2.ok) {
    retention = selectExpired({
      exports: list(p.d1Dir),
      changed: list(p.changedRoot),
      now: started,
      keepDays,
    });
    for (const f of retention.exports)
      rmSync(join(p.d1Dir, f), { force: true });
    for (const d of retention.changed)
      rmSync(join(p.changedRoot, d), { recursive: true, force: true });
  }

  // 4. The manifest.
  const manifest = buildManifest({
    copy: name,
    bucket: copy.bucket,
    database: copy.database,
    runStamp,
    started,
    finished: now(),
    keepDays,
    skipUploads,
    d1,
    r2,
    retention,
    tools,
  });
  writeFileSync(p.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  log(summaryLines(manifest).join("\n"));
  return manifest;
}

async function main() {
  let o;
  try {
    o = parseBackupArgs(process.argv.slice(2));
  } catch (e) {
    stop(e.message);
  }
  const folder = resolve(o.to);
  const files = o.all
    ? readdirSync(appDir)
        .filter((f) => /^wrangler\.[a-z][a-z0-9-]*\.jsonc$/.test(f))
        .sort()
    : [`wrangler.${o.name}.jsonc`];
  if (!files.length)
    stop("No copy config files (app/wrangler.<name>.jsonc) here.");
  const copies = files.map((file) => {
    if (!existsSync(join(appDir, file)))
      stop(`No such copy: app/${file} does not exist.`);
    const text = readFileSync(join(appDir, file), "utf8");
    return {
      file,
      ...readCopyConfig(text),
      accountId: accountIdFromConfig(text),
    };
  });

  const run = spawnTool;
  const rclone = toolVersion(run, "rclone");
  if (!rclone) stop(RCLONE_INSTALL);
  if (!o.dryRun) {
    needCloudflare();
    if (!existsSync(folder))
      stop(
        `The folder ${folder} does not exist. Make it (or connect the drive) first.`,
      );
  }
  const tools = {
    node: process.version,
    wrangler: toolVersion(run, "wrangler"),
    rclone,
  };

  let failed = 0;
  for (const copy of copies) {
    try {
      const credentials = r2Credentials(process.env, copy.accountId);
      const m = backupCopy({
        copy,
        credentials,
        folder,
        keepDays: o.keepDays,
        skipUploads: o.skipUploads,
        dryRun: o.dryRun,
        run,
        tools,
      });
      if (m && !m.ok) failed++;
    } catch (e) {
      // With --all, one copy's failure does not stop the others.
      failed++;
      console.error(`${copy.file}: not backed up: ${e.message}`);
    }
  }
  if (failed)
    stop(
      `${failed} of ${copies.length} cop${copies.length === 1 ? "y was" : "ies were"} not fully backed up (see above).`,
    );
  if (!o.dryRun) console.log(`\nDone. Backups are in ${folder}`);
}

const direct =
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(import.meta.url).toLowerCase();
if (direct) runCommand(main);
