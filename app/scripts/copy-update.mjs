// Updates a copy to the newest code: pull, build, migrate, redeploy, then check what answers.
//
//   pnpm copy:update <name>      one copy (its config file is app/wrangler.<name>.jsonc)
//   pnpm copy:update --all       every copy that has a config file here
//
//   --no-pull        use the code as it is here, without `git pull`
//   --allow-changes  deploy even though files here differ from the last commit (otherwise it
//                    stops before anything: the build uses the files here, not the commit, so
//                    another session's unfinished edits would ship)
//   --converter      also rebuild and redeploy the converter (done by itself when it needs it:
//                    its code changed since the revision it answers, its protocol differs,
//                    it is too old to say, or an earlier update did not finish deploying it)
//   --no-converter   never touch the converter (warns when it should have been deployed)
//   --ref            the GitHub branch the converter is built from (default: the current branch)
//
// Order, per copy: build and type check (a change that does not build stops here, with the
// database untouched), the converter when its protocol is unchanged, migrations, the app, the
// converter when the protocol changes, then a check: the copy's /health and the converter's
// /version must name the revision and protocol just deployed, or the command fails.
// How far it got is kept in app/wrangler.<name>.update.json (update-lib.mjs); running it again
// after a failure resumes there, and a converter deploy that failed or was skipped is retried
// even when the pull brings nothing new.
//
// The database migrations only ever add; the copy's files and settings are not touched. The
// converter keeps its key across deploys.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, readCopyConfig } from "./copy-lib.mjs";
import {
  appDir,
  buildViewer,
  currentBranch,
  deployApp,
  github,
  gitRevision,
  needCloudflare,
  needConverterSecrets,
  note,
  readConverterVersion,
  readHealth,
  repoDir,
  runCommand,
  sh,
  startConverter,
  step,
  stop,
  waitConverter,
} from "./copy-run.mjs";
import {
  commitOf,
  CONVERTER_PATHS,
  converterPlan,
  deployOrder,
  mark,
  newestMigration,
  parseState,
  releaseProblems,
  startState,
  statePath,
  stateText,
  uncommittedProblem,
} from "./update-lib.mjs";

const USAGE =
  "Usage: pnpm copy:update <name> | --all   [--no-pull] [--allow-changes] [--converter | --no-converter] [--ref <branch>]";

/** The protocol this code speaks (src/server/version.ts). */
function localProtocol() {
  const m = /export const CONVERTER_PROTOCOL = (\d+);/.exec(
    readFileSync(join(appDir, "src/server/version.ts"), "utf8"),
  );
  if (!m) stop("src/server/version.ts has no CONVERTER_PROTOCOL.");
  return Number(m[1]);
}

/** Whether converter/ changed between two commits; null when `from` is not known here. */
function converterChangedSince(from, to) {
  if (!/^[0-9a-f]{7,40}$/.test(from ?? "")) return null;
  const r = sh(`git diff --name-only ${from} ${to}`, { cwd: repoDir });
  return r.ok ? CONVERTER_PATHS.test(r.out) : null;
}

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2), {
    values: ["ref"],
    flags: ["all", "no-pull", "allow-changes", "converter", "no-converter"],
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
  const flag = opts.converter ? "on" : opts["no-converter"] ? "off" : null;

  if (!opts["allow-changes"]) {
    step("Checking for uncommitted changes");
    const status = sh("git status --porcelain", { cwd: repoDir });
    if (!status.ok) stop("`git status` failed, so it can't tell what would be deployed.");
    const problem = uncommittedProblem(status.out);
    if (problem) stop(problem);
    note("Nothing uncommitted: the deploy is exactly the last commit.");
  }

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
  const revision = gitRevision();
  const protocol = localProtocol();
  const migration = newestMigration(readdirSync(join(appDir, "drizzle")));
  if (revision.endsWith("+changes"))
    note(
      "--allow-changes: files here differ from the last commit. The app is deployed with them, but GitHub builds the converter from what is pushed.",
    );

  step("Building the viewer");
  buildViewer({ fresh: before !== after });

  let gh = null;
  const needGitHub = async () => {
    if (!gh) {
      gh = github();
      await needConverterSecrets(gh);
    }
    return gh;
  };

  let failed = 0;
  for (const copy of copies) {
    step(
      `Copy ${copy.worker}${copy.domain ? ` (https://${copy.domain})` : ""}`,
    );
    try {
      await updateCopy(copy, {
        flag,
        before,
        after,
        revision,
        protocol,
        migration,
        ref: opts.ref,
        needGitHub,
      });
    } catch (e) {
      // With --all, one copy's failure does not stop the others.
      if (!opts.all) throw e;
      failed++;
      console.error(`    Not updated: ${e.message}`);
    }
  }
  if (failed)
    stop(
      `${failed} of ${copies.length} copies were not updated (see above). Run the same command again to resume.`,
    );
  console.log(
    `\nDone. ${copies.length === 1 ? "The copy is" : `${copies.length} copies are`} on ${revision.slice(0, 7)}${revision.endsWith("+changes") ? " (with local changes)" : ""}, converter protocol ${protocol}.`,
  );
}

async function updateCopy(
  copy,
  { flag, before, after, revision, protocol, migration, ref, needGitHub },
) {
  const file = join(appDir, statePath(copy.file));
  let state = startState(
    existsSync(file) ? parseState(readFileSync(file, "utf8")) : null,
    { revision, protocol },
  );
  const save = (stage, outcome) => {
    if (stage) state = mark(state, stage, outcome);
    writeFileSync(file, stateText(state));
  };
  if (state.resumed)
    note(
      `Resuming the update that stopped part way (${statePath(copy.file)}).`,
    );

  // What is deployed now.
  const hasConverter = Boolean(copy.converter && copy.domain);
  const health = copy.domain ? await readHealth(copy.domain) : null;
  const deployed = health?.ok ? (health.protocol ?? 1) : null;
  const converterNow = copy.converterUrl
    ? await readConverterVersion(copy.converterUrl)
    : null;
  const changed =
    converterChangedSince(
      converterNow?.revision ? commitOf(converterNow.revision) : null,
      after,
    ) ??
    converterChangedSince(before, after) ??
    false;

  const plan = converterPlan({
    hasConverter,
    flag,
    changed,
    state,
    converter: converterNow,
    protocol,
  });
  if (plan.warning) note(`WARNING: ${plan.warning}`);
  if (hasConverter && plan.reasons.length && !plan.deploy)
    save("converter", "owed");
  else if (plan.deploy) {
    note(`The converter is deployed too: ${plan.reasons.join("; ")}.`);
    save("converter", "owed");
  } else if (state.converter === null) save("converter", "not-needed");
  else save();
  if (!hasConverter && copy.converterUrl)
    note(
      "The converter's address is not a workers.dev address made by the install, so it is not redeployed from here.",
    );

  const { order, explain } = deployOrder({
    deployed,
    protocol,
    converter: plan.deploy,
  });
  if (explain) note(explain);
  // GitHub sign-in and secrets are checked before anything is deployed, so a missing one
  // can't leave the app updated and the converter not.
  if (plan.deploy) await needGitHub();

  const appNeeded = state.app !== "done";
  if (appNeeded) {
    // Built on every run that deploys the app: the built Worker belongs to one copy's config.
    note("Building and type checking.");
    const built = deployApp(copy.file, "build", { must: null });
    save("build", built ? "done" : "failed");
    if (!built)
      stop(
        "The build or type check failed, so nothing was deployed and the database was not touched.",
      );
  } else
    note("The app was already deployed by the update that stopped; not again.");

  for (const part of order) {
    if (part === "converter")
      await deployConverter(copy, { ref, revision, needGitHub, save });
    else if (appNeeded) {
      const migrated = deployApp(copy.file, "migrate", { must: null });
      save("migrations", migrated ? "done" : "failed");
      if (!migrated)
        stop(
          "Applying the database migrations failed; the app was not deployed. Run this again to retry.",
        );
      const deployedApp = deployApp(copy.file, "deploy", { must: null });
      save("app", deployedApp ? "done" : "failed");
      if (!deployedApp)
        stop(
          "The app was built and migrated but not deployed. Run this again to retry.",
        );
    }
  }

  if (!copy.domain) {
    note(
      "No custom domain in the config, so the deployed versions can't be checked from here.",
    );
    save("check", "done");
    return;
  }
  note("Checking what the copy and its converter now answer.");
  const problems = releaseProblems({
    // A new version can take a little while to answer everywhere.
    health: await readHealth(
      copy.domain,
      9,
      (h) => h.ok && h.revision === revision,
    ),
    // With --no-converter the converter is left as it is (the warning above says so).
    converter:
      copy.converterUrl && flag !== "off"
        ? await readConverterVersion(copy.converterUrl, 3)
        : undefined,
    revision,
    protocol,
    migration,
    converterDeployed: plan.deploy,
  });
  if (problems.length) {
    save("check", "failed");
    stop(
      `The update finished, but the copy does not answer as expected:\n      - ${problems.join("\n      - ")}`,
    );
  }
  save("check", "done");
  note(
    state.converter === "owed"
      ? "The app answers the revision and protocol just deployed. The converter was left as it is."
      : "The app and the converter answer the revision and protocol just deployed.",
  );
}

async function deployConverter(copy, { ref, revision, needGitHub, save }) {
  try {
    const gh = await needGitHub();
    note(
      `Converter ${copy.converter}: asking GitHub to rebuild and redeploy it.`,
    );
    const run = await startConverter(gh, {
      portalUrl: `https://${copy.domain}`,
      converter: copy.converter,
      bucket: copy.bucket,
      ref: ref ?? currentBranch(),
      revision: commitOf(revision),
    });
    await waitConverter(gh, run, copy.converter);
    save("converter", "done");
  } catch (e) {
    save("converter", "failed");
    e.message = `${e.message}\nThe converter was not updated; running this again retries it.`;
    throw e;
  }
}

runCommand(main);
