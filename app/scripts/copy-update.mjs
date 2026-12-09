// Updates a copy to the newest code: pull, build, migrate, redeploy.
//
//   pnpm copy:update <name>      one copy (its config file is app/wrangler.<name>.jsonc)
//   pnpm copy:update --all       every copy that has a config file here
//
//   --no-pull        use the code as it is here, without `git pull`
//   --converter      also rebuild and redeploy the converter (done by itself when the pull
//                    brought changes to converter/)
//   --no-converter   never touch the converter
//   --ref            the GitHub branch the converter is built from (default: the current branch)
//
// The database migrations only ever add; the copy's files and settings are not touched. The
// converter keeps its key across deploys.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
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
  repoDir,
  runCommand,
  sh,
  startConverter,
  step,
  stop,
  waitConverter,
} from "./copy-run.mjs";

const USAGE =
  "Usage: pnpm copy:update <name> | --all   [--no-pull] [--converter | --no-converter] [--ref <branch>]";

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), {
    values: ["ref"],
    flags: ["all", "no-pull", "converter", "no-converter"],
  });
  if (opts.all ? args.length !== 0 : args.length !== 1) stop(USAGE);
  if (opts.converter && opts["no-converter"])
    stop("Use --converter or --no-converter, not both.");
  if (opts.ref && !/^[A-Za-z0-9._/-]{1,100}$/.test(opts.ref))
    stop("--ref must be a branch name");
  const files = opts.all
    ? readdirSync(appDir)
        .filter((f) => /^wrangler\.[a-z][a-z0-9-]*\.jsonc$/.test(f))
        .sort()
    : [`wrangler.${args[0]}.jsonc`];
  if (!opts.all && !/^[a-z][a-z0-9-]{0,29}$/.test(args[0])) stop(USAGE);
  if (!files.length)
    stop("No copy config files (app/wrangler.<name>.jsonc) here.");
  const copies = files.map((file) => {
    if (!existsSync(join(appDir, file)))
      stop(`No such copy: app/${file} does not exist.`);
    return {
      file,
      ...readCopyConfig(readFileSync(join(appDir, file), "utf8")),
    };
  });

  step("Checking sign-ins");
  needCloudflare();
  note("Cloudflare: Wrangler is signed in.");

  const head = () => sh("git rev-parse HEAD", { cwd: repoDir }).out.trim();
  const before = head();
  if (!opts["no-pull"]) {
    step("Getting the newest code");
    sh("git pull --ff-only", {
      cwd: repoDir,
      show: true,
      must: "`git pull` failed. Sort that out (or use --no-pull) and run this again.",
    });
  }
  const after = head();
  const changed =
    before !== after
      ? sh(`git diff --name-only ${before} ${after}`, { cwd: repoDir }).out
      : "";
  const converterChanged =
    /^(converter\/|\.github\/workflows\/converter\.yml)/m.test(changed);
  const doConverter =
    !opts["no-converter"] && (opts.converter || converterChanged);
  if (converterChanged && opts["no-converter"])
    note(
      "The converter's code changed, but --no-converter was given: it is left as it is.",
    );

  step("Building the viewer");
  buildViewer({ fresh: before !== after });

  let gh = null;
  if (doConverter && copies.some((c) => c.converter)) {
    gh = github();
    await needConverterSecrets(gh);
  }
  let failed = 0;
  for (const copy of copies) {
    step(
      `Copy ${copy.worker}${copy.domain ? ` (https://${copy.domain})` : ""}`,
    );
    try {
      let run = null;
      if (gh && copy.converter && copy.domain) {
        note(
          `Converter ${copy.converter}: asking GitHub to rebuild and redeploy it.`,
        );
        run = await startConverter(gh, {
          portalUrl: `https://${copy.domain}`,
          converter: copy.converter,
          bucket: copy.bucket,
          ref: opts.ref ?? currentBranch(),
        });
      } else if (doConverter)
        note(
          "No converter of its own in the config; nothing to redeploy there.",
        );
      deployApp(copy.file);
      if (run) await waitConverter(gh, run, copy.converter);
      if (copy.domain)
        note(
          (await healthy(copy.domain, 6))
            ? "It answers."
            : `https://${copy.domain}/health does not answer. Look at it in a browser.`,
        );
    } catch (e) {
      // With --all, one copy's failure does not stop the others.
      if (!opts.all) throw e;
      failed++;
      console.error(`    Not updated: ${e.message}`);
    }
  }
  if (failed)
    stop(`${failed} of ${copies.length} copies were not updated (see above).`);
  console.log(
    `\nDone. ${copies.length === 1 ? "The copy is" : `${copies.length} copies are`} on ${after.slice(0, 7)}.`,
  );
}

runCommand(main);
