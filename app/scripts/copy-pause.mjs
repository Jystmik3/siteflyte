// Turns a hosted copy off and back on (WET-54), for example when an invoice is still unpaid
// after Net 15. All its data is kept: pausing only makes the copy answer every page, sign-in
// and share link with a "paused" notice (src/server/pause.ts); resuming brings it all back.
//
//   pnpm copy:pause <name> [--note "unpaid invoice 2027-02"]   pause the copy
//   pnpm copy:resume <name>                                      turn it back on
//   pnpm copy:pause <name> --status                              say whether it is paused
//
// <name> picks the copy's config file, app/wrangler.<name>.jsonc. Each pause and resume is
// written to the copy's sign-in log, marked "pause command". It takes effect within about
// 15 seconds (each Worker re-reads the setting that often).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop, wrangler } from "./copy-run.mjs";
import { pauseSql } from "./pause-lib.mjs";
import { rowsFromWrangler } from "./sites-lib.mjs";

const USAGE =
  'Usage: pnpm copy:pause <name> [--note "unpaid invoice 2027-02"] | pnpm copy:pause <name> --status | pnpm copy:resume <name>';

async function main() {
  const resume = process.argv[2] === "resume";
  const { args, opts } = parseArgs(process.argv.slice(3), { values: ["note"], flags: ["status", "local"] });
  if (args.length !== 1 || !/^[a-z][a-z0-9-]{0,29}$/.test(args[0])) stop(USAGE);
  if (resume && (opts.note !== undefined || opts.status)) stop(USAGE);
  if (opts.status && opts.note !== undefined) stop(USAGE);
  const name = args[0];
  const file = `wrangler.${name}.jsonc`;
  if (!existsSync(join(appDir, file))) stop(`No such copy: app/${file} does not exist.`);
  readCopyConfig(readFileSync(join(appDir, file), "utf8"));
  if (!opts.local) needCloudflare();
  const where = opts.local ? "--local" : "--remote";
  const run = (sql) => wrangler(`d1 execute DB ${where} --yes --json --config "${file}" --command "${sql}"`);
  const said = (out) => /"text":\s*"([^"]+)"/.exec(out)?.[1] ?? out.trim().split("\n").slice(-3).join(" ").slice(0, 300);

  const now = Date.now();
  let sql;
  try {
    sql = opts.status ? pauseSql.status() : resume ? pauseSql.resume(now) : pauseSql.pause(opts.note, now);
  } catch (e) {
    stop(e.message);
  }
  const r = run(sql.replace(/\n/g, " "));
  if (!r.ok) {
    if (/no such table: copy_pause/i.test(r.out))
      stop(`${name} is on older code without the pause switch. Run pnpm copy:update ${name} first.`);
    stop(`${name}: the database change failed (${said(r.out)}). Nothing was changed.`);
  }
  if (opts.status) {
    const row = rowsFromWrangler(r.out)[0];
    if (!row) console.log(`${name} is on (not paused).`);
    else
      console.log(
        `${name} is PAUSED since ${new Date(Number(row.paused_at)).toLocaleString("en-US", { timeZone: "America/Denver" })} Mountain time${row.note ? ` (${row.note})` : ""}.`,
      );
    return;
  }
  console.log(
    resume
      ? `${name} is on again. Everyone can sign in and share links work within about 15 seconds.`
      : `${name} is paused. Within about 15 seconds every page, sign-in and share link shows a "paused" notice. Nothing was deleted; pnpm copy:resume ${name} turns it back on.`,
  );
}

runCommand(main);
