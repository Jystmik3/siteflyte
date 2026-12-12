// Builds and deploys one copy from its own config file, which is not committed:
//   pnpm deploy:copy wrangler.<name>.jsonc [--only build|migrate|deploy]
// Steps, in this order: build and type check, apply database migrations to that copy, deploy.
// The build comes first so a change that does not build never touches the database.
// `--only` runs one step (scripts/copy-update.mjs records each one; see README, "Updating").
// The deploy sets SITEFLYTE_REVISION (the git commit, "+changes" when files differ from it),
// which the copy's /health answers.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { gitRevision, runCommand, stop } from "./copy-run.mjs";

const USAGE =
  "Usage: pnpm deploy:copy wrangler.<name>.jsonc [--only build|migrate|deploy]  (the file must exist)";

runCommand(async () => {
  const [config, ...rest] = process.argv.slice(2);
  if (!config || !existsSync(config)) stop(USAGE);
  let only = null;
  if (rest.length) {
    if (
      rest.length !== 2 ||
      rest[0] !== "--only" ||
      !["build", "migrate", "deploy"].includes(rest[1])
    )
      stop(USAGE);
    only = rest[1];
  }
  // A copy answers only on its own domain. On a workers.dev or preview address it would be a
  // second front door: sign-in emails would name that address, and nobody would be watching it.
  const settings = readFileSync(config, "utf8").replace(/^\s*\/\/.*$/gm, "");
  for (const key of ["workers_dev", "preview_urls"]) {
    if (!new RegExp(`"${key}"\\s*:\\s*false`).test(settings))
      stop(
        `${config} must set "${key}": false (see wrangler.jsonc). Not deployed.`,
      );
  }
  const env = { ...process.env, SITEFLYTE_CONFIG: config };
  const run = (args, what) => {
    console.log(`\n> ${args.join(" ")}`);
    const r = spawnSync("pnpm", ["exec", ...args], {
      stdio: "inherit",
      env,
      shell: true,
    });
    if (r.status !== 0) stop(`${what} failed (see above).`);
  };
  if (!only || only === "build") {
    run(["vite", "build"], "The build");
    run(["tsc", "--noEmit"], "The type check");
  }
  if (!only || only === "migrate")
    run(
      [
        "wrangler",
        "d1",
        "migrations",
        "apply",
        "DB",
        "--remote",
        "--config",
        config,
      ],
      "Applying the migrations",
    );
  if (!only || only === "deploy") {
    // The build writes the deploy config next to the built Worker; wrangler picks it up.
    run(
      ["wrangler", "deploy", "--var", `SITEFLYTE_REVISION:${gitRevision()}`],
      "The deploy",
    );
  }
});
