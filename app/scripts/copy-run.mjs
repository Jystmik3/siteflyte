// What the install and update commands share for running other commands and for talking to
// GitHub (the converter is built and deployed by the `converter` workflow there, so nobody
// needs Docker). Text-only helpers are in copy-lib.mjs.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  converterAddress,
  repoFromRemote,
  sendOnce,
  withRetries,
} from "./copy-lib.mjs";
import { parseHealth, parseVersion } from "./update-lib.mjs";

export const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const repoDir = join(appDir, "..");
export const viewerDir = join(repoDir, "viewer");

export class Stop extends Error {}
/** A request that changes something did not get an answer from GitHub (it may still have got through). */
class Unreached extends Error {
  constructor(cause) {
    super(cause?.cause?.message ?? cause?.message ?? String(cause), { cause });
  }
}
export const stop = (message) => {
  throw new Stop(message);
};

let stepNo = 0;
export const step = (title) => console.log(`\n[${++stepNo}] ${title}`);
export const note = (text) => console.log(`    ${text}`);

/**
 * Runs one command line. `show: true` lets its output through; otherwise the output is
 * returned. `input` is fed to it and never shown (secrets go this way). Returns
 * { ok, out }; with `must`, a failure stops the whole command with that message.
 */
export function sh(command, { cwd = appDir, show = false, input, must } = {}) {
  if (show) console.log(`    > ${command}`);
  const r = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    input,
    stdio: show
      ? [input === undefined ? "ignore" : "pipe", "inherit", "inherit"]
      : ["pipe", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const ok = r.status === 0;
  if (!ok && must)
    stop(`${must}${show || !out.trim() ? "" : `\n${out.trim()}`}`);
  return { ok, out };
}

export const wrangler = (args, opts) => sh(`pnpm exec wrangler ${args}`, opts);

/**
 * The revision a deploy from here is: the checked-out commit, with "+changes" when tracked
 * files differ from it (such a build is not exactly any commit). Sent to the app at deploy
 * time and answered by its /health.
 */
export function gitRevision() {
  const head = sh("git rev-parse HEAD", { cwd: repoDir });
  if (!head.ok)
    stop("This is not a git checkout: `git rev-parse HEAD` failed.");
  const dirty = sh("git status --porcelain --untracked-files=no", {
    cwd: repoDir,
  });
  return `${head.out.trim()}${dirty.ok && dirty.out.trim() ? "+changes" : ""}`;
}

/** Stops unless Wrangler is signed in to Cloudflare. */
export function needCloudflare() {
  const r = wrangler("whoami");
  if (!r.ok || /not authenticated|not logged in/i.test(r.out))
    stop(
      "Wrangler is not signed in to Cloudflare. Run `pnpm exec wrangler login` in app/ (or set CLOUDFLARE_API_TOKEN), then run this again.",
    );
}

// ---------- GitHub

/**
 * A GitHub token for this repository's remote: GITHUB_TOKEN or GH_TOKEN if set, else the
 * GitHub CLI's (`gh auth token`), else the sign-in git itself already uses for github.com
 * (`git credential fill`). It is held in memory only and sent only to api.github.com.
 */
function githubToken() {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (env) return env.trim();
  const gh = sh("gh auth token");
  if (gh.ok && gh.out.trim() && !/\s/.test(gh.out.trim())) return gh.out.trim();
  const git = sh("git credential fill", {
    cwd: repoDir,
    input: "protocol=https\nhost=github.com\n\n",
  });
  const m = /^password=(.+)$/m.exec(git.out);
  return git.ok && m ? m[1].trim() : null;
}

/** A small client for this repository on GitHub, or a Stop with what to do instead. */
export function github() {
  const remote = sh("git remote get-url origin", { cwd: repoDir });
  const repo = remote.ok ? repoFromRemote(remote.out) : null;
  if (!repo)
    stop(
      "This folder's git remote `origin` is not a GitHub repository, so the converter workflow cannot be run from here.",
    );
  const token = githubToken();
  if (!token)
    stop(
      "No GitHub sign-in found. Install the GitHub CLI and run `gh auth login`, or set GITHUB_TOKEN to a token that may run workflows on this repository.",
    );
  const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
  const api = async (path, { unreachedThrows, ...init } = {}) => {
    const send = async () => {
      const res = await fetch(`${base}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "siteflyte-install",
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
      });
      if (res.status >= 502 && res.status <= 504) {
        await res.body?.cancel();
        throw new Error(`GitHub answered ${res.status}`);
      }
      return res;
    };
    // A read is asked again when the connection drops or GitHub is briefly unavailable: the
    // wait for the converter build makes one every 20 s for up to 45 minutes, and one dropped
    // connection used to end the whole command. A request that changes something (starting
    // the workflow) is sent once here, since a repeat could start it twice; with
    // `unreachedThrows` the dropped connection is thrown as Unreached so the caller can check
    // whether it got through before sending it again (startConverter does).
    const read = !init.method || init.method === "GET";
    let res;
    try {
      res = await (read ? withRetries(send) : send());
    } catch (e) {
      if (!read && unreachedThrows) throw new Unreached(e);
      stop(
        `GitHub couldn't be reached for ${init.method ?? "GET"} ${path}${read ? " after 5 tries" : ""} (${e?.cause?.message ?? e?.message ?? e}). Check the connection, then look at the repository's Actions tab before running this again.`,
      );
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      stop(
        `GitHub answered ${res.status} for ${init.method ?? "GET"} ${path}. ${body}`,
      );
    }
    return res;
  };
  return { repo, api };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Stops unless the repository has the two secrets the converter workflow deploys with. */
export async function needConverterSecrets(gh) {
  const res = await gh.api("/actions/secrets?per_page=100");
  const names = ((await res.json()).secrets ?? []).map((s) => s.name);
  const missing = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"].filter(
    (n) => !names.includes(n),
  );
  if (missing.length)
    stop(
      `The GitHub repository ${gh.repo.owner}/${gh.repo.repo} is missing the secret${missing.length > 1 ? "s" : ""} ${missing.join(" and ")}.\n` +
        'Add them once (README, "Before you start"), then run this again.',
    );
}

/** The branch the workflow should run from: the one checked out here. */
export function currentBranch() {
  const r = sh("git rev-parse --abbrev-ref HEAD", { cwd: repoDir });
  const b = r.out.trim();
  return r.ok && b && b !== "HEAD" ? b : "main";
}

/**
 * Asks GitHub to run the `converter` workflow for one copy; returns the run. GitHub builds
 * what is on GitHub: local changes to converter/ that are not pushed are not in it.
 */
export async function startConverter(
  gh,
  { portalUrl, converter, bucket, ref, revision },
) {
  const since = Date.now() - 15_000;
  const listRuns = async () =>
    (
      await (
        await gh.api(
          "/actions/workflows/converter.yml/runs?event=workflow_dispatch&per_page=20",
        )
      ).json()
    ).workflow_runs ?? [];
  const findRun = async () =>
    (await listRuns()).find((r) => Date.parse(r.created_at) >= since) ?? null;
  // Runs that existed before the first send. After a dropped start request, only a run not in
  // this list counts as ours (no clock comparison), and GitHub is watched for about 30 s before
  // anything is sent again, since a new run can take several seconds to be listed.
  const before = new Set((await listRuns()).map((r) => r.id));
  const newRun = async () => {
    for (let i = 0; i < 6; i++) {
      await sleep(5_000);
      const run = (await listRuns()).find((r) => !before.has(r.id));
      if (run) return run;
    }
    return null;
  };
  const dispatch = () =>
    gh.api("/actions/workflows/converter.yml/dispatches", {
      method: "POST",
      unreachedThrows: true,
      body: JSON.stringify({
        ref,
        // The workflow stops if GitHub's `ref` is not at this commit (not pushed, or moved on).
        inputs: {
          portal_url: portalUrl,
          name: converter,
          bucket,
          ...(revision ? { revision } : {}),
        },
      }),
    });
  // A dropped connection on the start request used to end the command (twice on Dec 13).
  // It is sent again only after GitHub shows no new run for about 30 s.
  let run;
  try {
    run = await sendOnce(dispatch, newRun, {
      again: (e) => e instanceof Unreached,
      wait: (ms) => {
        note(
          "GitHub didn't answer the start request; watching for about 30 s to see whether it got through before sending it again.",
        );
        return sleep(ms);
      },
    });
  } catch (e) {
    if (!(e instanceof Unreached)) throw e;
    stop(
      `GitHub couldn't be reached to start the converter workflow after 4 tries (${e.message}). Check the connection, then look at the repository's Actions tab before running this again.`,
    );
  }
  for (let i = 0; i < 30 && !run; i++) {
    await sleep(4_000);
    run = await findRun();
  }
  if (!run)
    stop(
      "The converter workflow was asked to run but no run showed up on GitHub. Look at the repository's Actions tab.",
    );
  note(`Run: ${run.html_url}`);
  return { id: run.id, url: run.html_url, started: Date.now() };
}

/** Waits for that run and returns the converter's address, read from the deploy job's log. */
export async function waitConverter(gh, run, converter) {
  note(
    "Waiting for GitHub to build and deploy the container. This usually takes 5 to 15 minutes.",
  );
  for (;;) {
    const r = await (await gh.api(`/actions/runs/${run.id}`)).json();
    if (r.status === "completed") {
      if (r.conclusion !== "success")
        stop(
          `The converter workflow ended as "${r.conclusion}". See ${run.url}`,
        );
      break;
    }
    if (Date.now() - run.started > 45 * 60_000)
      stop(
        `The converter workflow is still running after 45 minutes. See ${run.url}`,
      );
    await sleep(20_000);
  }
  const jobs =
    (await (await gh.api(`/actions/runs/${run.id}/jobs`)).json()).jobs ?? [];
  const deploy = jobs.find((j) => j.name === "deploy");
  const log = deploy
    ? await (await gh.api(`/actions/jobs/${deploy.id}/logs`)).text()
    : "";
  const address = converterAddress(log, converter);
  if (!address)
    stop(
      `The converter was deployed, but its address was not in the log. Find it in Cloudflare (Workers, ${converter}) and run this again with --converter-url <address>.`,
    );
  return address;
}

/** Builds the viewer into the app, installing either side's packages first if they are missing. */
export function buildViewer({ fresh = false } = {}) {
  if (fresh || !existsSync(join(viewerDir, "node_modules")))
    sh("npm ci", {
      cwd: viewerDir,
      show: true,
      must: "Installing the viewer's packages failed.",
    });
  sh("npm run build:portal", {
    cwd: viewerDir,
    show: true,
    must: "Building the viewer failed.",
  });
  if (fresh || !existsSync(join(appDir, "node_modules")))
    sh("pnpm install --frozen-lockfile", {
      show: true,
      must: "Installing the app's packages failed.",
    });
}

/**
 * One stage of deploying one copy (scripts/deploy-copy.mjs): "build" (build and type check),
 * "migrate" (apply database migrations) or "deploy". Without a stage, all three in that order.
 * Stops the command on a failure with `must` (a message; null to return false instead).
 */
export function deployApp(
  config,
  stage,
  { must = "The app was not deployed." } = {},
) {
  return sh(
    `node scripts/deploy-copy.mjs ${config}${stage ? ` --only ${stage}` : ""}`,
    {
      show: true,
      must,
    },
  ).ok;
}

/**
 * The copy's /health (update-lib.mjs parseHealth), asked up to `tries` times 10 s apart
 * until `until` holds for it (default: it answers ok). Returns the last answer.
 */
export async function readHealth(domain, tries = 1, until = (h) => h.ok) {
  let last = { ok: false, problem: "no answer" };
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(10_000);
    try {
      const res = await fetch(`https://${domain}/health`, {
        redirect: "manual",
        headers: { "cache-control": "no-cache" },
        signal: AbortSignal.timeout(15_000),
      });
      last = parseHealth(res.status, await res.text());
      if (until(last)) return last;
    } catch (e) {
      last = {
        ok: false,
        problem: `no answer (${e?.cause?.message ?? e?.message ?? e})`,
      };
    }
  }
  return last;
}

/** The converter's GET /version { revision, protocol }, or null (older converter, or no answer). */
export async function readConverterVersion(converterUrl, tries = 1) {
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(10_000);
    try {
      const res = await fetch(new URL("/version", converterUrl), {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      const v = parseVersion(res.status, await res.text());
      if (v) return v;
    } catch {
      /* not answering */
    }
  }
  return null;
}

/** True once https://<domain>/health answers; a new address can take a few minutes. */
export async function healthy(domain, tries = 18) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`https://${domain}/health`, {
        redirect: "manual",
      });
      if (res.ok && (await res.json()).ok === true) return true;
    } catch {
      /* not answering yet */
    }
    await sleep(10_000);
  }
  return false;
}

/** Runs `main`, printing a Stop as a plain message. */
export async function runCommand(main) {
  try {
    await main();
  } catch (e) {
    if (e instanceof Stop || e?.name === "Error") {
      console.error(`\nStopped: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}
