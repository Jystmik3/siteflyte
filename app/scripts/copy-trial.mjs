// Marks a hosted copy as on its free trial, and takes the mark off when the client goes on to
// monthly billing. During a trial every new share link works for 30 days, with no other choice
// (src/server/trial.ts). Links that already exist keep the life they have.
//
//   pnpm copy:trial <name>            the copy is on a trial
//   pnpm copy:trial <name> --end      the client is on monthly billing: no more limit
//   pnpm copy:trial <name> --status   say whether it is on a trial
//
// <name> picks the copy's config file, app/wrangler.<name>.jsonc. Each change is written to the
// copy's sign-in log, marked "trial command". Nothing ends a trial by itself.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop, wrangler } from "./copy-run.mjs";
import { rowsFromWrangler } from "./sites-lib.mjs";
import { trialSql } from "./trial-lib.mjs";

const USAGE = "Usage: pnpm copy:trial <name> [--end | --status] [--local]";

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), { values: [], flags: ["end", "status", "local"] });
  if (args.length !== 1 || !/^[a-z][a-z0-9-]{0,29}$/.test(args[0]) || (opts.end && opts.status)) stop(USAGE);
  const name = args[0];
  const file = `wrangler.${name}.jsonc`;
  if (!existsSync(join(appDir, file))) stop(`No such copy: app/${file} does not exist.`);
  readCopyConfig(readFileSync(join(appDir, file), "utf8"));
  if (!opts.local) needCloudflare();
  const now = Date.now();
  const sql = opts.status ? trialSql.status() : opts.end ? trialSql.end(now) : trialSql.start(now);
  const r = wrangler(
    `d1 execute DB ${opts.local ? "--local" : "--remote"} --yes --json --config "${file}" --command "${sql.replace(/\n/g, " ")}"`,
  );
  if (!r.ok) {
    if (/no such table: copy_trial/i.test(r.out))
      stop(`${name} is on older code without the trial setting. Run pnpm copy:update ${name} first.`);
    const said = /"text":\s*"([^"]+)"/.exec(r.out)?.[1] ?? r.out.trim().split("\n").slice(-3).join(" ").slice(0, 300);
    stop(`${name}: ${opts.status ? "the trial setting could not be read" : "the database change failed"} (${said}).${opts.status ? "" : " Nothing was changed."}`);
  }
  if (opts.status) {
    const row = rowsFromWrangler(r.out)[0];
    console.log(
      row
        ? `${name} is on a TRIAL, marked ${new Date(Number(row.started_at)).toLocaleString("en-US", { timeZone: "America/Denver" })} Mountain time.`
        : `${name} is not on a trial.`,
    );
    return;
  }
  console.log(
    opts.end
      ? `${name} is no longer on a trial. New share links can have any life. Links made during the trial still stop after 30 days: the client makes new ones.`
      : `${name} is on a trial. New share links work for 30 days. Links that already exist did not change. When the client goes on to monthly billing: pnpm copy:trial ${name} --end`,
  );
}

runCommand(main);
