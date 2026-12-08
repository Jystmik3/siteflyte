// Builds and deploys one copy from its own config file, which is not committed:
//   pnpm deploy:copy wrangler.<name>.jsonc
// Steps: apply database migrations to that copy, build with its config, deploy.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const config = process.argv[2];
if (!config || !existsSync(config)) {
  console.error("Usage: pnpm deploy:copy wrangler.<name>.jsonc  (the file must exist)");
  process.exit(1);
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
