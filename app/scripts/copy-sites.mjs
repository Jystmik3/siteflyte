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
//   --snapshot --out <dir>   also keep the month's result on file: <dir>/sites-<name>-<month>.json.
//                     A snapshot already there is never replaced; both counts are printed,
//                     with whether they differ.
//
// A site is active in a month if it existed and was open at any moment of that month. A site
// closed during the month still counts for it; from the next month on it does not, until it is
// reopened. The months a site was open come from its history (the site_events table), so the
// count for a past month is the same whenever it is run. A copy on older code has no history
// yet: it is counted from closed_at alone, and a note says so.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop, wrangler } from "./copy-run.mjs";
import { copyReport, countSites, currentMonth, keepSnapshot, monthRange, rowsFromWrangler, snapshotOf } from "./sites-lib.mjs";

const USAGE =
  "Usage: pnpm copy:sites <name> | --all   [--month 2026-12] [--tz America/Denver] [--price 25] [--local] [--snapshot --out <dir>]";

/** Wrangler's own words for a failed read: the "text" of its JSON error when there is one. */
const said = (out) =>
  /"text":\s*"([^"]+)"/.exec(out)?.[1] ?? (out.trim().split("\n").slice(-3).join(" ").slice(0, 300) || "no answer");

/**
 * The copy's sites and their history. A copy on older code has no site_events table (then
 * events is null and the count falls back to closed_at), or not even closed_at (every site open).
 */
function readSites(file, local) {
  const query = (sql) =>
    wrangler(`d1 execute DB ${local ? "--local" : "--remote"} --json --config "${file}" --command "${sql}"`);
  const run = (columns) => query(`SELECT ${columns} FROM sites ORDER BY created_at, code`);
  let r = run("code, name, created_at, closed_at");
  let old = false;
  if (!r.ok && /no such column: closed_at/i.test(r.out)) {
    old = true;
    r = run("code, name, created_at");
  }
  if (!r.ok) throw new Error(said(r.out));
  const rows = rowsFromWrangler(r.out);
  if (old) return { rows, events: null, old };
  const e = query("SELECT site_code, kind, at FROM site_events ORDER BY at, id");
  if (!e.ok && /no such table: site_events/i.test(e.out)) return { rows, events: null, old };
  if (!e.ok) throw new Error(said(e.out));
  return { rows, events: rowsFromWrangler(e.out), old };
}

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), {
    values: ["month", "tz", "price", "out"],
    flags: ["all", "local", "snapshot"],
  });
  if (opts.all ? args.length !== 0 : args.length !== 1) stop(USAGE);
  if (!opts.all && !/^[a-z][a-z0-9-]{0,29}$/.test(args[0])) stop(USAGE);
  const timeZone = opts.tz ?? "America/Denver";
  const price = opts.price === undefined ? 25 : Number(opts.price);
  if (!/^\d+(\.\d{1,2})?$/.test(String(opts.price ?? "25"))) stop("--price must be dollars, for example 25");
  if (opts.snapshot && !opts.out) stop("--snapshot needs the folder to keep it in: --out <dir>");
  if (opts.out && !opts.snapshot) stop("--out is the folder for --snapshot; add --snapshot, or leave --out off.");
  if (opts.snapshot && opts.local) stop("--snapshot keeps the count of a deployed copy; leave --local off.");
  const outDir = opts.out ? resolve(String(opts.out)) : null;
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
  let differ = 0;
  for (const file of files) {
    const name = file.slice("wrangler.".length, -".jsonc".length);
    try {
      const { rows, events, old } = readSites(file, opts.local);
      const counted = countSites(rows, range, events);
      total += counted.active.length;
      const note = old
        ? "this copy is on older code: no site can be closed yet"
        : events
          ? ""
          : "this copy is on older code with no history of closing and reopening: a site that was reopened counts for every month since it was added. Update the copy.";
      console.log(copyReport(name, counted, { price, timeZone, note, end: range.end }).join("\n"));
      if (outDir) {
        const snap = snapshotOf(name, counted, { month: range.month, timeZone, price, history: Boolean(events) });
        const kept = keepSnapshot(outDir, snap);
        if (kept.written) console.log(`    snapshot written: ${kept.file}`);
        else {
          differ += kept.same ? 0 : 1;
          const b = kept.before;
          console.log(`    snapshot already on file, left as it is: ${kept.file}`);
          if (b)
            console.log(
              `      on file (taken ${String(b.takenAt ?? "?")}): ${b.activeSites} active = $${Number(b.amount).toFixed(2)}: ${(b.active ?? []).map((s) => s.code).join(" ") || "none"}`,
            );
          console.log(
            `      now: ${snap.activeSites} active = $${snap.amount.toFixed(2)}: ${snap.active.map((s) => s.code).join(" ") || "none"}`,
          );
          console.log(kept.same ? "      They are the same." : `      They DIFFER: ${kept.lines.join("; ")}.`);
        }
      }
    } catch (e) {
      failed++;
      console.log(`${name}: could not be read (${e.message})`);
    }
    console.log("");
  }
  if (files.length > 1)
    console.log(`Total: ${total} active site${total === 1 ? "" : "s"} = $${(total * price).toFixed(2)}`);
  if (differ)
    console.log(
      `${differ} snapshot${differ === 1 ? "" : "s"} on file differ${differ === 1 ? "s" : ""} from today's count. Nothing was replaced; bill from the snapshot unless you know why it changed.`,
    );
  if (failed) stop(`${failed} cop${failed === 1 ? "y" : "ies"} could not be read, so the total is short.`);
}

runCommand(main);
