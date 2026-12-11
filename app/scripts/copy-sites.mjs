// Counts a copy's sites for one month: what whoever hosts copies for other people bills from.
// It only reads the copy's database.
//
//   pnpm copy:sites <name>       one copy (its config file is app/wrangler.<name>.jsonc)
//   pnpm copy:sites --all        every copy that has a config file here
//
//   --month 2026-12   the month to count (default: the month it is now)
//   --tz              the time zone months begin and end in (default: America/Denver)
//   --price           dollars per active site per month (default: 25)
//   --local           read the local dev database instead of the deployed copy's
//
// A site is active in a month if it existed and was open at any moment of that month. A site
// closed during the month still counts for it; from the next month on it does not. Reopening
// a site forgets that it was closed, so it counts for every month since it was added.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop, wrangler } from "./copy-run.mjs";
import { copyReport, countSites, currentMonth, monthRange, rowsFromWrangler } from "./sites-lib.mjs";

const USAGE =
  "Usage: pnpm copy:sites <name> | --all   [--month 2026-12] [--tz America/Denver] [--price 25] [--local]";

/** The copy's sites. A copy on older code has no closed_at yet: then every site is open. */
function readSites(file, local) {
  const run = (columns) =>
    wrangler(
      `d1 execute DB ${local ? "--local" : "--remote"} --json --config "${file}" --command "SELECT ${columns} FROM sites ORDER BY created_at, code"`,
    );
  let r = run("code, name, created_at, closed_at");
  let old = false;
  if (!r.ok && /no such column: closed_at/i.test(r.out)) {
    old = true;
    r = run("code, name, created_at");
  }
  if (!r.ok) {
    // Wrangler's own words: the "text" of its JSON error when there is one.
    const said = /"text":\s*"([^"]+)"/.exec(r.out)?.[1];
    throw new Error(said ?? (r.out.trim().split("\n").slice(-3).join(" ").slice(0, 300) || "no answer"));
  }
  return { rows: rowsFromWrangler(r.out), old };
}

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), {
    values: ["month", "tz", "price"],
    flags: ["all", "local"],
  });
  if (opts.all ? args.length !== 0 : args.length !== 1) stop(USAGE);
  if (!opts.all && !/^[a-z][a-z0-9-]{0,29}$/.test(args[0])) stop(USAGE);
  const timeZone = opts.tz ?? "America/Denver";
  const price = opts.price === undefined ? 25 : Number(opts.price);
  if (!/^\d+(\.\d{1,2})?$/.test(String(opts.price ?? "25"))) stop("--price must be dollars, for example 25");
  const range = monthRange(opts.month ?? currentMonth(new Date(), timeZone), timeZone);

  const files = opts.all
    ? readdirSync(appDir)
        .filter((f) => /^wrangler\.[a-z][a-z0-9-]*\.jsonc$/.test(f))
        .sort()
    : [`wrangler.${args[0]}.jsonc`];
  if (!files.length) stop("No copy config files (app/wrangler.<name>.jsonc) here.");
  for (const file of files) {
    if (!existsSync(join(appDir, file))) stop(`No such copy: app/${file} does not exist.`);
    readCopyConfig(readFileSync(join(appDir, file), "utf8"));
  }
  if (!opts.local) needCloudflare();

  console.log(
    `Sites for ${range.month} (${timeZone}), $${price.toFixed(2)} per active site${opts.local ? ", local dev databases" : ""}\n`,
  );
  let total = 0;
  let failed = 0;
  for (const file of files) {
    const name = file.slice("wrangler.".length, -".jsonc".length);
    try {
      const { rows, old } = readSites(file, opts.local);
      const counted = countSites(rows, range);
      total += counted.active.length;
      const note = old ? "this copy is on older code: no site can be closed yet" : "";
      console.log(copyReport(name, counted, { price, timeZone, note, end: range.end }).join("\n"));
    } catch (e) {
      failed++;
      console.log(`${name}: could not be read (${e.message})`);
    }
    console.log("");
  }
  if (files.length > 1)
    console.log(`Total: ${total} active site${total === 1 ? "" : "s"} = $${(total * price).toFixed(2)}`);
  if (failed) stop(`${failed} cop${failed === 1 ? "y" : "ies"} could not be read, so the total is short.`);
}

runCommand(main);
