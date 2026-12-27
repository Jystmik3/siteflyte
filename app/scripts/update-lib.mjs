// The update command's decisions (scripts/copy-update.mjs), kept apart so they can be tested:
// its state file, what to deploy and in which order, and the check after deploying.
//
// The state file, app/wrangler.<name>.update.json (git-ignored, next to the copy's config),
// records how far the last update of that copy got:
//   { revision, protocol, build, migrations, app, converter, check, updatedAt }
// Each stage is null (not done yet), "done" or "failed"; converter can also be "owed" (it has
// to be deployed but wasn't: skipped with --no-converter, or the update stopped before it) or
// "not-needed". A rerun for the same revision resumes: stages already done are not repeated.
// A converter that is owed or failed stays owed across later updates until one deploys it.

export const CONVERTER_PATHS =
  /^(converter\/|\.github\/workflows\/converter\.yml)/m;

/** The state file for a copy's config file name (wrangler.<name>.jsonc). */
export function statePath(configFile) {
  return configFile.replace(/\.jsonc$/, ".update.json");
}

const OUTCOMES = new Set(["done", "failed", "owed", "not-needed"]);
const STAGES = ["build", "migrations", "app", "converter", "check"];

/** The state read from its file's text, or null when there is none or it can't be used. */
export function parseState(text) {
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    return null;
  }
  if (!s || typeof s !== "object" || typeof s.revision !== "string")
    return null;
  const out = {
    revision: s.revision,
    protocol: Number.isInteger(s.protocol) ? s.protocol : null,
  };
  for (const stage of STAGES)
    out[stage] = OUTCOMES.has(s[stage]) ? s[stage] : null;
  out.updatedAt = typeof s.updatedAt === "string" ? s.updatedAt : null;
  return out;
}

/**
 * The state this update starts from. The same revision as an update that stopped part way:
 * resumed, so stages already done are skipped. Anything else is a fresh start, except that a
 * converter still owed (or failed) stays owed; and after a failed final check, the converter
 * deployed by that update is deployed again too, since the check could not confirm it.
 */
export function startState(prev, { revision, protocol }) {
  if (prev && prev.revision === revision && prev.check === null)
    return { ...prev, protocol, resumed: true };
  const owed =
    prev &&
    (prev.converter === "owed" ||
      prev.converter === "failed" ||
      (prev.check === "failed" && prev.converter === "done"));
  return {
    revision,
    protocol,
    build: null,
    migrations: null,
    app: null,
    converter: owed ? "owed" : null,
    check: null,
    updatedAt: null,
    resumed: false,
  };
}

/** The state with one stage's outcome recorded. */
export function mark(state, stage, outcome, now = new Date()) {
  if (!STAGES.includes(stage)) throw new Error(`No such stage: ${stage}`);
  return { ...state, [stage]: outcome, updatedAt: now.toISOString() };
}

/** The text written to the state file. */
export function stateText(state) {
  const { resumed: _resumed, ...rest } = state;
  return `${JSON.stringify(rest, null, 2)}\n`;
}

/**
 * The copy's /health answer: { ok: true, revision, protocol, migrations } (null for what an
 * older build doesn't say) or { ok: false, problem }.
 */
export function parseHealth(status, text) {
  if (status !== 200) return { ok: false, problem: `answered ${status}` };
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, problem: "did not answer JSON" };
  }
  if (!body || body.ok !== true)
    return { ok: false, problem: `answered ${String(text).slice(0, 200)}` };
  return {
    ok: true,
    revision: typeof body.revision === "string" ? body.revision : null,
    protocol: Number.isInteger(body.protocol) ? body.protocol : null,
    migrations: typeof body.migrations === "string" ? body.migrations : null,
  };
}

/** The converter's /version answer { revision, protocol }, or null (an older converter answers 404). */
export function parseVersion(status, text) {
  if (status !== 200) return null;
  try {
    const v = JSON.parse(text);
    if (typeof v?.revision === "string" && Number.isInteger(v?.protocol))
      return { revision: v.revision, protocol: v.protocol };
  } catch {}
  return null;
}

/** The commit part of a revision ("<sha>" or "<sha>+changes"). */
export const commitOf = (revision) => String(revision ?? "").split("+")[0];

/**
 * Whether to deploy the converter and why. `flag` is "on" (--converter), "off"
 * (--no-converter) or null; `changed` whether converter/ changed since the converter's own
 * revision (or in this pull); `converter` its /version answer (null: none, or too old to say).
 * Returns { deploy, reasons, warning }: with --no-converter, reasons it should have been
 * deployed become a warning and it stays owed.
 */
export function converterPlan({
  hasConverter,
  flag,
  changed,
  state,
  converter,
  protocol,
}) {
  if (!hasConverter) return { deploy: false, reasons: [], warning: null };
  const reasons = [];
  if (flag === "on") reasons.push("--converter was given");
  if (changed) reasons.push("its code changed");
  if (state.converter === "owed" || state.converter === "failed")
    reasons.push("an earlier update did not finish deploying it");
  if (!converter)
    reasons.push(
      "it does not say its version (it is older than this check, or did not answer)",
    );
  else if (converter.protocol !== protocol)
    reasons.push(
      `it is on protocol ${converter.protocol} and this code on ${protocol}`,
    );
  if (flag === "off") {
    const protocolDiffers = !converter || converter.protocol !== protocol;
    return {
      deploy: false,
      reasons,
      warning: reasons.length
        ? `The converter should be deployed (${reasons.join("; ")}), but --no-converter was given.` +
          (protocolDiffers
            ? " Its protocol differs from the portal's: conversions will fail until it is updated with --converter."
            : "")
        : null,
    };
  }
  return { deploy: reasons.length > 0, reasons, warning: null };
}

/**
 * The deploy order. With the same protocol on both sides the converter goes first: the old
 * portal works with the new converter, so nothing breaks between the two deploys. When the
 * protocol changes, either order leaves a window where conversions are refused; the app goes
 * first (its update is quick) and the converter right after. `deployed` is the protocol the
 * copy's /health named before the update (null: unknown or too old to say).
 */
export function deployOrder({ deployed, protocol, converter }) {
  if (!converter) return { order: ["app"], explain: null };
  if (deployed === protocol)
    return { order: ["converter", "app"], explain: null };
  return {
    order: ["app", "converter"],
    explain:
      `The converter protocol changes (${deployed ?? "unknown"} to ${protocol}): the portal and the converter ` +
      "only work together once both are updated, so the app is deployed first and the converter right after. " +
      "Conversions started in between fail with a message to retry; retry them once this update is done.",
  };
}

/**
 * What is wrong with the copy after the update: a list of plain sentences, empty when the
 * app and converter answer as expected. `converter` is the converter's /version (undefined:
 * the copy has no converter); `converterDeployed` whether this update deployed it.
 */
export function releaseProblems({
  health,
  converter,
  revision,
  protocol,
  migration,
  converterDeployed,
}) {
  const problems = [];
  if (!health?.ok) {
    problems.push(
      `/health does not answer ok (${health?.problem ?? "no answer"}).`,
    );
    return problems;
  }
  if (health.revision !== revision)
    problems.push(
      `The app answers revision ${health.revision ?? "(none)"}, but ${revision} was deployed.`,
    );
  if (health.protocol !== protocol)
    problems.push(
      `The app answers converter protocol ${health.protocol ?? "(none)"}, expected ${protocol}.`,
    );
  if (migration && health.migrations !== migration)
    problems.push(
      `The database's newest migration is ${health.migrations ?? "(unknown)"}, expected ${migration}.`,
    );
  if (converter === undefined) return problems;
  if (!converter) {
    problems.push(
      "The converter does not answer /version: it is older than the portal. Update the copy with --converter.",
    );
    return problems;
  }
  if (converter.protocol !== protocol)
    problems.push(
      `The converter is on protocol ${converter.protocol} and the portal on ${protocol}: conversions will fail. Update the copy with --converter.`,
    );
  if (converterDeployed && commitOf(converter.revision) !== commitOf(revision))
    problems.push(
      `The converter answers revision ${converter.revision}, but ${commitOf(revision)} was deployed. Is the newest code pushed to GitHub?`,
    );
  return problems;
}

/** The newest migration file name (wrangler records the file name), or null when there is none. */
export function newestMigration(fileNames) {
  const sql = fileNames.filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  return sql.at(-1) ?? null;
}

// Files an untracked (new, not git-ignored) file can ship from: the app, the viewer it bundles
// and the converter. A new file elsewhere (docs, notes) is not deployed, so it does not count.
const SHIPPED_DIRS = /^(app|viewer|converter)\//;

/**
 * Why the working tree must not be deployed, or null when it can be. `porcelain` is the output
 * of `git status --porcelain` (git-ignored files never appear in it). The deploy builds from the
 * files here, not from the last commit, so another session's unfinished edits would ship too.
 */
export function uncommittedProblem(porcelain) {
  const files = String(porcelain ?? "")
    .split("\n")
    // Only status lines ("XY path"); git's warnings on stderr (line endings and such) are not files.
    .filter((l) => /^[ MTADRCU?!]{2} \S/.test(l))
    .map((l) => ({ code: l.slice(0, 2), path: l.slice(3).replace(/^"|"$/g, "") }))
    .filter((f) => f.code !== "??" || SHIPPED_DIRS.test(f.path))
    .map((f) => f.path);
  if (!files.length) return null;
  const shown = files.slice(0, 10).map((f) => `      ${f}`).join("\n");
  const more = files.length > 10 ? `\n      and ${files.length - 10} more` : "";
  return (
    `Files here differ from the last commit, and the deploy builds from these files, not from the commit:\n${shown}${more}\n` +
    "    Commit (or set aside) these changes first. If they belong to another session, wait for it to commit. " +
    "To deploy them anyway, add --allow-changes."
  );
}
