// Creates a new copy of SiteFlyte from nothing, in the Cloudflare account Wrangler is signed in to:
//
//   pnpm copy:new <name> --domain <host name> --email-from <address> [options]
//
//   <name>            short name for the copy, for example: acme. Everything is named after it:
//                     Worker and database siteflyte-<name>, bucket siteflyte-<name>-files,
//                     converter siteflyte-converter-<name>, config file wrangler.<name>.jsonc
//   --domain          the copy's address, for example acme.example.com. Its domain must be in
//                     the same Cloudflare account; the DNS record and certificate are made for you
//   --email-from      the address sign-in emails come from (README, "Email")
//   --email-provider  cloudflare (default) or resend
//   --org             your name, for emails, markups and the handover sheet (default SiteFlyte)
//   --owner           create the first owner account with this email address. Without it, the
//                     command to do so is printed at the end
//   --skip-converter  no flight converter yet (uploads will say it isn't set up)
//   --converter-url   use a converter that is already deployed, instead of deploying one
//   --ref             the GitHub branch the converter is built from (default: the current branch)
//   --location        where the database should live: wnam, enam, weur, eeur, apac or oc
//   --reuse           carry on with a database or bucket of these names that already exists
//
// What it does, in order: checks the sign-ins it needs; creates the database and the bucket;
// writes the config file; has GitHub build and deploy the converter; builds the viewer; applies
// the database migrations and deploys the app at its address; gives the app and the converter
// the same new random key (never shown, never written to disk); creates the first owner.
// It can be run again after a failure: it carries on from the config file it wrote.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkDomain,
  checkEmailFrom,
  checkText,
  copyNames,
  databaseIdFrom,
  newKey,
  parseArgs,
  readCopyConfig,
  renderConfig,
  setVar,
} from "./copy-lib.mjs";
import {
  appDir,
  buildViewer,
  currentBranch,
  deployApp,
  github,
  healthy,
  needCloudflare,
  needConverterSecrets,
  note,
  runCommand,
  sh,
  startConverter,
  step,
  stop,
  waitConverter,
  wrangler,
} from "./copy-run.mjs";

const USAGE =
  "Usage: pnpm copy:new <name> --domain <host name> --email-from <address>\n" +
  "       [--email-provider cloudflare|resend] [--org <your name>] [--owner <email>]\n" +
  "       [--skip-converter | --converter-url <address>] [--ref <branch>] [--location <hint>] [--reuse]";

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), {
    values: [
      "domain",
      "email-from",
      "email-provider",
      "org",
      "owner",
      "converter-url",
      "ref",
      "location",
    ],
    flags: ["skip-converter", "reuse"],
  });
  if (args.length !== 1 || !opts.domain) stop(USAGE);
  const name = args[0];
  const names = copyNames(name);
  const domain = checkDomain(opts.domain);
  const emailFrom = checkEmailFrom(opts["email-from"]);
  const provider = opts["email-provider"] ?? "cloudflare";
  if (!["cloudflare", "resend"].includes(provider))
    stop("--email-provider must be cloudflare or resend");
  const org = checkText("--org", opts.org ?? "SiteFlyte") || "SiteFlyte";
  if (opts.location && !/^(wnam|enam|weur|eeur|apac|oc)$/.test(opts.location))
    stop("--location must be one of wnam, enam, weur, eeur, apac, oc");
  if (opts.ref && !/^[A-Za-z0-9._/-]{1,100}$/.test(opts.ref))
    stop("--ref must be a branch name");
  if (opts["skip-converter"] && opts["converter-url"])
    stop("Use --skip-converter or --converter-url, not both.");
  let givenConverter = null;
  if (opts["converter-url"]) {
    try {
      const u = new URL(opts["converter-url"]);
      if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash)
        throw new Error();
      givenConverter = u.origin;
    } catch {
      stop(
        "--converter-url must be an https address with nothing after the host name",
      );
    }
  }
  const configPath = join(appDir, names.config);
  const resuming = existsSync(configPath);

  step("Checking sign-ins");
  needCloudflare();
  note("Cloudflare: Wrangler is signed in.");
  const wantConverter = !opts["skip-converter"] && !givenConverter;
  let gh = null;
  if (wantConverter) {
    gh = github();
    await needConverterSecrets(gh);
    note(
      `GitHub: ${gh.repo.owner}/${gh.repo.repo} has the two secrets the converter workflow needs.`,
    );
  }

  step(`Database ${names.database}`);
  const listDatabases = () =>
    wrangler("d1 list --json", {
      must: "Could not list the account's databases.",
    }).out;
  let databaseId = databaseIdFrom(listDatabases(), names.database);
  if (resuming) {
    const have = readCopyConfig(readFileSync(configPath, "utf8"));
    if (
      have.worker !== names.worker ||
      have.database !== names.database ||
      have.bucket !== names.bucket
    )
      stop(
        `${names.config} exists but is not a config this command wrote for "${name}". Move it away or pick another name.`,
      );
    if (have.domain !== domain)
      stop(
        `${names.config} is for ${have.domain}, not ${domain}. Edit the file or pick another name.`,
      );
    if (!databaseId || databaseId !== have.databaseId)
      stop(
        `${names.config} names a database that is not in this Cloudflare account.`,
      );
    note(`Carrying on from ${names.config}.`);
  } else if (databaseId) {
    if (!opts.reuse)
      stop(
        `A database named ${names.database} already exists. Pick another name, or add --reuse to build this copy on it.`,
      );
    note("Already there; reusing it (--reuse).");
  } else {
    wrangler(
      `d1 create ${names.database}${opts.location ? ` --location ${opts.location}` : ""}`,
      { must: "The database was not created." },
    );
    databaseId = databaseIdFrom(listDatabases(), names.database);
    if (!databaseId)
      stop(
        "The database was created but does not show in the account's list yet. Run this again with --reuse in a minute.",
      );
    note("Created.");
  }

  step(`File bucket ${names.bucket}`);
  const info = wrangler(`r2 bucket info ${names.bucket}`);
  if (info.ok) {
    if (!resuming && !opts.reuse)
      stop(
        `A bucket named ${names.bucket} already exists. Pick another name, or add --reuse to build this copy on it.`,
      );
    note("Already there.");
  } else if (/10006|does not exist|not found|NoSuchBucket/i.test(info.out)) {
    wrangler(`r2 bucket create ${names.bucket}`, {
      must: "The bucket was not created. (R2 must be switched on for the account: Cloudflare dashboard, R2.)",
    });
    note("Created.");
  } else stop(`Could not check the bucket.\n${info.out.trim()}`);

  step(`Config file app/${names.config}`);
  let config;
  if (resuming) {
    config = readFileSync(configPath, "utf8");
    note("Kept as it is.");
  } else {
    config = renderConfig(
      readFileSync(join(appDir, "wrangler.jsonc"), "utf8"),
      {
        name,
        ...names,
        databaseId,
        domain,
        vars: {
          EMAIL_PROVIDER: provider,
          EMAIL_FROM: emailFrom,
          ORG_NAME: org,
          CONVERTER_URL: givenConverter ?? "",
        },
      },
    );
    writeFileSync(configPath, config);
    note("Written. It is git-ignored: keep it, the update command needs it.");
  }
  if (givenConverter) {
    config = setVar(config, "CONVERTER_URL", givenConverter);
    writeFileSync(configPath, config);
  }

  let run = null;
  let converterUrl = readCopyConfig(config).converterUrl;
  if (wantConverter && !converterUrl) {
    step(`Converter ${names.converter}: asking GitHub to build and deploy it`);
    const ref = opts.ref ?? currentBranch();
    note(
      `From branch "${ref}" as it is on GitHub (changes not pushed are not in it).`,
    );
    run = await startConverter(gh, {
      portalUrl: `https://${domain}`,
      converter: names.converter,
      bucket: names.bucket,
      ref,
    });
  } else if (wantConverter) {
    note(`Converter already connected: ${converterUrl}`);
  }

  step("Building the viewer");
  buildViewer();

  if (run) {
    step("Converter: waiting for GitHub");
    converterUrl = await waitConverter(gh, run, names.converter);
    config = setVar(config, "CONVERTER_URL", converterUrl);
    writeFileSync(configPath, config);
    note(`Deployed: ${converterUrl}`);
  }

  step(`Deploying the app to https://${domain}`);
  deployApp(names.config);

  if (converterUrl) {
    step("Giving the app and the converter the same new key");
    const converter = readCopyConfig(config).converter ?? names.converter;
    const key = newKey();
    // Cloudflare can refuse a secret for a few seconds after a deploy; try a few times.
    const put = async (args, failed) => {
      for (let tries = 1; ; tries++) {
        const r = wrangler(`secret put CONVERTER_KEY ${args}`, { input: key });
        if (r.ok) return;
        if (tries === 4) stop(`${failed}
${r.out.trim()}`);
        note("Cloudflare did not take the key yet; trying again in 15 seconds.");
        await new Promise((done) => setTimeout(done, 15_000));
      }
    };
    await put(`-c ../converter/worker/wrangler.jsonc --name ${converter}`, "The key was not set on the converter.");
    await put(`-c ${names.config}`, "The key was not set on the app. Run this command again: both sides must hold the same key.");
    note("Set on both. It was not shown and is not saved anywhere else.");
  }

  step("First owner");
  if (opts.owner) {
    const r = spawnSync(
      process.execPath,
      [
        "scripts/account.mjs",
        "owner",
        String(opts.owner),
        "--config",
        names.config,
      ],
      { cwd: appDir, stdio: "inherit" },
    );
    if (r.status !== 0)
      stop(
        "The owner was not created. Run the account command yourself (below).",
      );
  } else {
    note(
      "Not created (no --owner). Nobody can sign in until you run, in app/:",
    );
    note(`  pnpm account owner you@example.com --config ${names.config}`);
  }

  step("Checking the copy answers");
  const up = await healthy(domain);
  note(
    up
      ? `https://${domain}/health answers.`
      : `https://${domain}/health does not answer yet. A new address can take a few minutes; try it in a browser.`,
  );

  console.log(`
Done. The copy "${name}" is at https://${domain}

Still yours to do, once per domain, in the Cloudflare dashboard:
  1. Turn off Real user monitoring for the domain: open the domain, Speed, Real user monitoring,
     "Disable completely". Until then Cloudflare adds its own script to viewer and share pages.
  2. Email: the domain of ${emailFrom || "your EMAIL_FROM address"} must be set up for sending (README, "Email").
${converterUrl ? "" : "\nNo converter is connected: flight uploads will say it isn't set up. Run this command again without --skip-converter to add one.\n"}
For a client on a free trial (new share links work for 30 days):  pnpm copy:trial ${name}
To update this copy later:  pnpm copy:update ${name}`);
}

runCommand(main);
