/*
 * Which build of the portal this is, and which converter it can work with.
 *
 * CONVERTER_PROTOCOL is the version of the contract between the portal and the converter. The
 * converter has the same constant (converter/worker/src/version.ts; a test checks that the two
 * agree). Change the number, on both sides in the same commit, whenever any of these change in
 * a way the other side's older build would get wrong:
 *   - the job request (POST /jobs: JobRequest in flights.ts and converter/worker/src/job.ts)
 *   - the claim (POST /converter/claim: what is sent, what 409 means, the reply)
 *   - flight.json and status.json as the converter writes them
 * 3: the job's `dir` may be a day's later flight, "20261223-02" … "-99" (WET-96).
 * 2: claims made only as a gate (no system: horizontal null), `heights` in flight.json,
 *    `partial` in status.json. 1 (never sent): everything before.
 *
 * The portal sends its protocol with every job (PROTOCOL_HEADER); the converter refuses a job
 * of another protocol with 409 and its own number, and answers a job it takes with its
 * protocol and revision. A converter older than this check answers 202 with neither: the job
 * is then failed here at once (its claims answer 409, so it publishes nothing).
 *
 * The revision (the git commit the copy was deployed from) is set at deploy time by
 * scripts/deploy-copy.mjs (`wrangler deploy --var SITEFLYTE_REVISION:<commit>`).
 */

export const CONVERTER_PROTOCOL = 3;
export const PROTOCOL_HEADER = "x-siteflyte-protocol";

export const CONVERTER_OLDER =
  "The converter is on an older version than the portal. Update the copy with --converter.";
export const PORTAL_OLDER =
  "The portal is on an older version than the converter. Update the copy (pnpm copy:update).";

/**
 * Why the converter's answer to a job means the versions don't match, or null when they do
 * (or the answer is about something else: see converterReplyError in converter.ts).
 */
export function protocolProblem(status: number, body: string): string | null {
  let reply: unknown = null;
  try {
    reply = JSON.parse(body);
  } catch {}
  const protocol = (reply as { protocol?: unknown } | null)?.protocol;
  if (status >= 200 && status < 300) {
    // Taken. A converter that doesn't name its protocol predates the check.
    if (typeof protocol !== "number") return CONVERTER_OLDER;
    return compare(protocol);
  }
  if (
    status === 409 &&
    (reply as { error?: unknown } | null)?.error === "protocol" &&
    typeof protocol === "number"
  )
    return compare(protocol);
  return null;
}

const compare = (theirs: number) =>
  theirs < CONVERTER_PROTOCOL
    ? CONVERTER_OLDER
    : theirs > CONVERTER_PROTOCOL
      ? PORTAL_OLDER
      : null;

type HealthEnv = { DB: D1Database; SITEFLYTE_REVISION?: string };

/**
 * GET /health, open to anyone: whether the Worker answers, which commit it was deployed from,
 * its converter protocol and the newest database migration applied (from wrangler's own
 * d1_migrations table; null when it can't be read). Nothing about the copy's sites or people.
 */
export async function handleHealth(env: HealthEnv): Promise<Response> {
  let migrations: string | null = null;
  try {
    const row = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1",
    ).first<{
      name: string;
    }>();
    migrations = row?.name ?? null;
  } catch {
    // No migrations table (a fresh local database) or the database is unreachable.
  }
  return Response.json(
    {
      ok: true,
      revision: env.SITEFLYTE_REVISION || "unknown",
      protocol: CONVERTER_PROTOCOL,
      migrations,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
