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
//
// The 14 days start at the copy's first sign-in, not when it is marked (Michael 2027-01-01).
// --status says whether they have started, when they end, and the billing day after.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, repoDir, runCommand, sh, stop, wrangler } from "./copy-run.mjs";
import { rowsFromWrangler } from "./sites-lib.mjs";
import { TRIAL_DAYS, trialSql } from "./trial-lib.mjs";

const USAGE = "Usage: pnpm copy:trial <name> [--end | --status] [--local]";

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), { values: [], flags: ["end", "status", "local"] });
  if (args.length !== 1 || !/^[a-z][a-z0-9-]{0,29}$/.test(args[0]) || (opts.end && opts.status)) stop(USAGE);
  const name = args[0];
  const file = `wrangler.${name}.jsonc`;
  if (!existsSync(join(appDir, file))) stop(`No such copy: app/${file} does not exist.`);
  const config = readCopyConfig(readFileSync(join(appDir, file), "utf8"));
  if (!opts.local) needCloudflare();
  // A waiting trial is started by the app at the first sign-in; code older than that never
  // would, and the client's first sign-in would go unrecorded. So the copy must run it first.
  if (!opts.local && !opts.end && !opts.status) await needTrialClock(name, config.domain);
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
    if (!row) return console.log(`${name} is not on a trial.`);
    const started = Number(row.started_at);
    if (!started) return console.log(`${name} is on a TRIAL that has not started: its 14 days start at the first sign-in.`);
    const mt = (ms) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", ...(ms === started ? { timeStyle: "short" } : {}) });
    const ends = started + TRIAL_DAYS * 86_400_000;
    console.log(`${name} is on a TRIAL: started ${mt(started)} Mountain time (first sign-in), ends ${mt(ends)}, billing day ${mt(ends + 86_400_000)}.`);
    return;
  }
  if (!opts.end) {
    const now2 = rowsFromWrangler(wrangler(`d1 execute DB ${opts.local ? "--local" : "--remote"} --yes --json --config "${file}" --command "${trialSql.status()}"`).out)[0];
    console.log(Number(now2?.started_at) ? `Someone has signed in to ${name} before, so its 14 days started now.` : `No one has signed in to ${name} yet: its 14 days start at the first sign-in.`);
  }
  console.log(
    opts.end
      ? `${name} is no longer on a trial. New share links can have any life. Links made during the trial still stop after 30 days: the client makes new ones.`
      : `${name} is on a trial. New share links work for 30 days. Links that already exist did not change. When the client goes on to monthly billing: pnpm copy:trial ${name} --end`,
  );
}

/** Stops unless the deployed copy runs code that starts a waiting trial at the first sign-in. */
async function needTrialClock(name, domain) {
  if (!domain) stop(`${name}: its config has no custom domain, so its deployed code cannot be checked.`);
  let revision = "";
  try {
    const res = await fetch(`https://${domain}/health`);
    revision = String((await res.json()).revision ?? "");
  } catch (e) {
    stop(`${name}: https://${domain}/health did not answer (${e.message}). Nothing was changed.`);
  }
  const commit = revision.replace(/\+changes$/, "");
  if (!/^[0-9a-f]{40}$/.test(commit)) stop(`${name}: /health gave no revision. Run pnpm copy:update ${name} first. Nothing was changed.`);
  sh("git fetch -q origin", { cwd: repoDir });
  const code = sh(`git show ${commit}:app/src/server/trial.ts`, { cwd: repoDir });
  if (!code.ok || !code.out.includes("startTrialClock"))
    stop(`${name} runs ${commit.slice(0, 7)}, older code that does not start a trial at the first sign-in. Run pnpm copy:update ${name} first. Nothing was changed.`);
}

runCommand(main);
