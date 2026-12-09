// Builds and deploys one copy from its own config file, which is not committed:
//   pnpm deploy:copy wrangler.<name>.jsonc
// Steps: apply database migrations to that copy, build with its config, deploy.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const config = process.argv[2];
if (!config || !existsSync(config)) {
  console.error("Usage: pnpm deploy:copy wrangler.<name>.jsonc  (the file must exist)");
  process.exit(1);
}
// A copy answers only on its own domain. On a workers.dev or preview address it would be a
// second front door: sign-in emails would name that address, and nobody would be watching it.
const settings = readFileSync(config, "utf8").replace(/^\s*\/\/.*$/gm, "");
for (const key of ["workers_dev", "preview_urls"]) {
  if (!new RegExp(`"${key}"\\s*:\\s*false`).test(settings)) {
    console.error(`${config} must set "${key}": false (see wrangler.jsonc). Not deployed.`);
    process.exit(1);
  }
}
const env = { ...process.env, SITEFLYTE_CONFIG: config };
const run = (args) => {
  console.log(`\n> ${args.join(" ")}`);
  const r = spawnSync("pnpm", ["exec", ...args], { stdio: "inherit", env, shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(["wrangler", "d1", "migrations", "apply", "DB", "--remote", "--config", config]);
run(["vite", "build"]);
run(["tsc", "--noEmit"]);
// The build writes the deploy config next to the built Worker; wrangler picks it up.
run(["wrangler", "deploy"]);
