// Works out one invoice of a copy: what whoever hosts copies for other people bills from.
// It only reads the copy's database.
//
//   pnpm copy:sites <name>       one copy (its config file is app/wrangler.<name>.jsonc)
//   pnpm copy:sites --all        every copy that has a config file here
//
//   --month 2026-12   the invoice of December 1 (default: the 1st of the month it is now)
//   --date 2027-02-21 instead of --month: the invoice of a client's own billing day
//   --day 31          with --date, only when the month is too short for the client's billing day:
//                     --date 2027-02-28 --day 31
//   --new             the client's first invoice: the time before it was the free trial
//   --last            the client is leaving: no month ahead. --date is their next billing day
//   --tz              the time zone months begin and end in (default: America/Denver)
//   --first           dollars for a copy's first active site (default: 25)
//   --extra           dollars for each additional active site (default: 5)
//   --local           read the local dev database instead of the deployed copy's
//
//   --snapshot --out <dir>   also keep the month's result on file: <dir>/sites-<name>-<month>.json.
//                     A snapshot already there is never replaced; both counts are printed,
//                     with whether they differ.
//
// Hosted clients are billed on their own billing day (the day after their 14-day trial ends,
// no partial months; Michael 2026-12-18): use --date for those.
// An invoice has the first site for the month ahead ($25, if any site is open on the billing
// day), and each additional site for the month just finished ($5 for each site after the first
// that was open at any time in it, even for a day). If no site was open when that month began
// but one was opened during it, its $25 is on this invoice too (Michael 2026-12-28). When a site
// was open comes from its history (the site_events table), so the count for a past month is the
// same whenever it is run. A copy on older code has no history yet: it is counted from
// closed_at alone, and a note says so.
//
// Each site also shows what it stores and its average new data a month over its life, from the
// count the app makes in its daily sweep (the owner's Usage panel shows the same one). An additional site
// above 10 GB a month is marked OVER. The amounts are not changed for it: that follows a talk
// with the client (Michael 2026-12-18).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import { appDir, needCloudflare, runCommand, stop, wrangler } from "./copy-run.mjs";
import {
  addStorage,
  billingRange,
  copyReport,
  countSites,
  currentMonth,
  invoiceOf,
  keepSnapshot,
  monthInvoiceRange,
  openSitesAt,
  PRICING,
  pricingText,
  rowsFromWrangler,
  snapshotOf,
} from "./sites-lib.mjs";

const USAGE =
  "Usage: pnpm copy:sites <name> | --all   [--month 2026-12 | --date 2027-02-21 [--day 31]] [--new | --last] [--tz America/Denver] [--first 25] [--extra 5] [--local] [--snapshot --out <dir>]";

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

/**
 * What each site stores, as the app last counted it: { usage } or, when it cannot be read,
 * { usage: null, problem }. That never stops the count of sites: it is said on the copy's lines.
 */
function readUsage(file, local) {
  const r = wrangler(
    `d1 execute DB ${local ? "--local" : "--remote"} --json --config "${file}" --command "SELECT site_code, bytes, computed_at FROM usage_cache"`,
  );
  if (!r.ok) return { usage: null, problem: said(r.out) };
  try {
    return { usage: rowsFromWrangler(r.out), problem: "" };
  } catch (e) {
    return { usage: null, problem: e.message };
  }
}

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), {
    values: ["month", "date", "day", "tz", "price", "first", "extra", "out"],
    flags: ["all", "local", "snapshot", "new", "last"],
  });
  if (opts.all ? args.length !== 0 : args.length !== 1) stop(USAGE);
  if (!opts.all && !/^[a-z][a-z0-9-]{0,29}$/.test(args[0])) stop(USAGE);
  const timeZone = opts.tz ?? "America/Denver";
  if (opts.price !== undefined)
    stop("--price is gone: a copy now pays --first (default 25) for its first active site and --extra (default 5) for each other.");
  const dollars = (value, flag, fallback) => {
    if (value === undefined) return fallback;
    if (!/^\d+(\.\d{1,2})?$/.test(String(value))) stop(`${flag} must be dollars, for example ${fallback}`);
    return Number(value);
  };
  const pricing = { first: dollars(opts.first, "--first", PRICING.first), extra: dollars(opts.extra, "--extra", PRICING.extra) };
  if (opts.snapshot && !opts.out) stop("--snapshot needs the folder to keep it in: --out <dir>");
  if (opts.out && !opts.snapshot) stop("--out is the folder for --snapshot; add --snapshot, or leave --out off.");
  if (opts.snapshot && opts.local) stop("--snapshot keeps the count of a deployed copy; leave --local off.");
  const outDir = opts.out ? resolve(String(opts.out)) : null;
  if (opts.month !== undefined && opts.date !== undefined) stop("Use --month or --date, not both.");
  if (opts.day !== undefined && opts.date === undefined) stop("--day goes with --date.");
  if (opts.new && opts.last) stop("Use --new or --last, not both.");
  if ((opts.new || opts.last) && opts.all) stop("--new and --last are for one client: name the copy instead of --all.");
  const kind = opts.new ? "new" : opts.last ? "last" : "";
  let range;
  try {
    range =
      opts.date !== undefined
        ? billingRange(opts.date, timeZone, opts.day)
        : monthInvoiceRange(opts.month ?? currentMonth(new Date(), timeZone), timeZone);
  } catch (e) {
    stop(e.message);
  }
  const early = range.end > new Date();
  if (early && opts.snapshot && !opts.last)
    stop(`That billing day has not started yet, so the count can still change. Keep the snapshot on or after ${range.month}.`);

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

  if (range.unsure && opts.snapshot)
    stop(`${range.month} is the last day of its month. Add the client's real billing day to keep a snapshot, for example --day ${range.month.slice(-2)} or --day 31.`);
  console.log(
    `Invoice of ${range.month} (${timeZone}); each copy pays ${pricingText(pricing)}${opts.local ? "; local dev databases" : ""}`,
  );
  if (early) console.log("That day has not started yet: this is the count so far, and it can still change.");
  if (range.unsure)
    console.log(`${range.month} is the last day of its month. If the client's billing day is a later day, add it, for example --day 31.`);
  console.log("");
  let owed = 0;
  let failed = 0;
  let differ = 0;
  let over = 0;
  for (const file of files) {
    const name = file.slice("wrangler.".length, -".jsonc".length);
    try {
      const { rows, events, old } = readSites(file, opts.local);
      const { usage, problem } = readUsage(file, opts.local);
      const counted = addStorage(countSites(rows, range, events), rows, usage);
      const invoice = invoiceOf(counted, openSitesAt(rows, range.end, events), { pricing, kind });
      if (kind !== "new") over += counted.active.filter((s) => s.over).length;
      owed += invoice.amount;
      const note = old
        ? "this copy is on older code: no site can be closed yet"
        : events
          ? ""
          : "this copy is on older code with no history of closing and reopening: a site that was reopened counts for every month since it was added. Update the copy.";
      console.log(copyReport(name, counted, invoice, { range, pricing, timeZone, note }).join("\n"));
      // Everything on the copy is newer than the time counted: most likely the trial was in it.
      const before = [...counted.active, ...counted.closed];
      if (!kind && before.length && before.every((s) => s.created && s.created > range.start))
        console.log("    Every site was added in the time counted. If this is the client's first invoice, add --new: the trial is free.");
      if (problem) console.log(`    Storage could not be read, so no site was checked against the data limit: ${problem}`);
      if (outDir) {
        const snap = snapshotOf(name, counted, invoice, { month: range.month, range, timeZone, pricing, history: Boolean(events) });
        const kept = keepSnapshot(outDir, snap);
        if (kept.written) console.log(`    snapshot written: ${kept.file}`);
        else {
          differ += kept.same ? 0 : 1;
          const b = kept.before;
          console.log(`    snapshot already on file, left as it is: ${kept.file}`);
          if (b)
            console.log(
              `      on file (taken ${String(b.takenAt ?? "?")}): $${Number(b.amount).toFixed(2)}, sites counted: ${(b.active ?? []).map((s) => s.code).join(" ") || "none"}`,
            );
          console.log(
            `      now: $${snap.amount.toFixed(2)}, sites counted: ${snap.active.map((s) => s.code).join(" ") || "none"}`,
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
    console.log(`Total: $${owed.toFixed(2)} (each copy priced on its own)`);
  if (over)
    console.log(
      `${over} additional site${over === 1 ? " is" : "s are"} over the monthly data limit (marked OVER). The amounts above do not include the higher price.`,
    );
  if (differ)
    console.log(
      `${differ} snapshot${differ === 1 ? "" : "s"} on file differ${differ === 1 ? "s" : ""} from today's count. Nothing was replaced; bill from the snapshot unless you know why it changed.`,
    );
  if (failed) stop(`${failed} cop${failed === 1 ? "y" : "ies"} could not be read, so the total is short.`);
}

runCommand(main);
