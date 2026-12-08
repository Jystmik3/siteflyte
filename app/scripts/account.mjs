// The account command: for whoever controls the copy's Cloudflare account. It writes straight
// to the copy's database with Wrangler; nothing on the website can do what it does.
//
//   pnpm account owner <email>                  create the first owner (or make an existing account an owner and switch it on)
//   pnpm account code <email>                   issue a one-time sign-in code for an existing account (recovery, support)
//   pnpm account email <old email> <new email>  change an account's email address
//
// Add `--config wrangler.<name>.jsonc` to pick a copy, and `--local` for the local dev database
// (the default is the deployed copy's database, `--remote`).
// Every use is written to the copy's sign-in log, marked "account command".
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { codeHash, newCode, normalizeEmail, sqlFor } from "./account-lib.mjs";

function usage(problem) {
  if (problem) console.error(`${problem}\n`);
  console.error(
    [
      "Usage:",
      "  pnpm account owner <email>",
      "  pnpm account code <email>",
      "  pnpm account email <old email> <new email>",
      "Options: --config wrangler.<name>.jsonc   --local (the local dev database)",
    ].join("\n"),
  );
  process.exit(1);
}

function main(argv) {
  const args = [];
  let config;
  let local = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--config") config = argv[++i];
    else if (argv[i] === "--local") local = true;
    else if (argv[i] === "--remote") local = false;
    else if (argv[i].startsWith("--")) usage(`Unknown option ${argv[i]}`);
    else args.push(argv[i]);
  }
  if (config && (!existsSync(config) || /["`$%^&|<>]/.test(config))) usage(`No such config file: ${config}`);
  const [command, ...rest] = args;
  const emails = rest.map((e) => normalizeEmail(e));
  if (emails.some((e) => !e)) usage("That doesn't look like an email address.");
  const now = Date.now();
  let plan;
  if (command === "owner" && emails.length === 1) plan = sqlFor.owner(emails[0], now);
  else if (command === "code" && emails.length === 1) plan = sqlFor.code(emails[0], newCode(), now);
  else if (command === "email" && emails.length === 2) plan = sqlFor.email(emails[0], emails[1], now);
  else usage();

  // The SQL goes through a temporary file, so the code never appears in a command line or in
  // Wrangler's output.
  const dir = mkdtempSync(join(tmpdir(), "siteflyte-account-"));
  const file = join(dir, "account.sql");
  try {
    writeFileSync(file, plan.sql);
    // One command line for the shell; the two paths are the only parts that vary, and both
    // are quoted (the config path was checked to exist above).
    const command = [
      "pnpm exec wrangler d1 execute DB",
      local ? "--local" : "--remote",
      "--yes",
      `--file "${file}"`,
      config ? `--config "${config}"` : "",
    ].join(" ");
    const r = spawnSync(command, { stdio: ["ignore", "ignore", "inherit"], shell: true });
    if (r.status !== 0) {
      console.error("\nThe database change failed. Nothing was issued.");
      process.exit(r.status ?? 1);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(plan.done);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));

