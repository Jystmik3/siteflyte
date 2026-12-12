/*
 * Which build of the converter this is, and which portal it can work with.
 *
 * CONVERTER_PROTOCOL is the contract between the portal and the converter; the portal has the
 * same constant (app/src/server/version.ts, where the rule for changing it is written down, and
 * a test there checks the two agree). Change both in the same commit whenever the job request,
 * the claim, or flight.json / status.json change.
 *
 * The revision (the git commit it was deployed from) is set by the converter workflow
 * (`wrangler deploy --var SITEFLYTE_REVISION:<commit>`).
 */

export const CONVERTER_PROTOCOL = 2;
export const PROTOCOL_HEADER = "x-siteflyte-protocol";

export type VersionEnv = { SITEFLYTE_REVISION?: string };

/** What GET /version reveals, to anyone: the commit and the protocol, nothing else. */
export function version(env: VersionEnv): { revision: string; protocol: number } {
  return { revision: env.SITEFLYTE_REVISION || "unknown", protocol: CONVERTER_PROTOCOL };
}

/**
 * 409 for a job sent by a portal on another protocol (or one too old to send any), with this
 * converter's protocol so the portal can tell which side is behind; null when they match.
 */
export function protocolRefusal(header: string | null, env: VersionEnv): Response | null {
  if (header !== null && header.trim() === String(CONVERTER_PROTOCOL)) return null;
  const theirs = header !== null && /^\d{1,4}$/.test(header.trim()) ? Number(header.trim()) : null;
  const message =
    theirs !== null && theirs > CONVERTER_PROTOCOL
      ? "The converter is on an older version than the portal. Update the copy with --converter."
      : "The portal is on an older version than the converter. Update the copy (pnpm copy:update).";
  return Response.json({ error: "protocol", message, ...version(env) }, { status: 409 });
}
