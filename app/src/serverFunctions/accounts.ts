import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { isOwner } from "@/server/access";
import {
  invite,
  listAccounts,
  listEvents,
  remove,
  renewInvite,
  setEnabled,
  setRole,
  signOutEverywhere,
} from "@/server/accounts";
import { inviteMail, mailerFor } from "@/server/email";
import { markNewsSeen, newsSeen } from "@/server/newsSeen";
import { ensureOwnerMiddleware, ensureUserMiddleware } from "@/server/middleware";
import { currentUser } from "@/server/session";
import { sourceUrl } from "@/server/settings";
import { allowEmail, coarseOrigin, logEvent, normalizeEmail } from "@/server/signin";
import { REFRESH_NOW, refreshUsage, siteUsage } from "@/server/usage";

function requestOrigin() {
  const request = getRequest();
  return {
    site: new URL(request.url).origin,
    origin: coarseOrigin(request.headers, (request as { cf?: { country?: unknown } }).cf?.country),
  };
}

/**
 * Who is signed in, for the bar at the top of every page (null when nobody is), and where the
 * "Source code" link at the foot of every page goes.
 */
export const getMe = createServerFn().handler(async () => {
  const user = await currentUser(getRequest(), env);
  return {
    me: user ? { email: user.email, owner: isOwner(user), newsSeen: await newsSeen(env.DB, user.id) } : null,
    sourceUrl: sourceUrl(env),
  };
});

/** The signed-in person closed "What's new": they have seen the notes up to this one. */
export const sawNews = createServerFn({ method: "POST" })
  .middleware([ensureUserMiddleware])
  .validator(z.object({ id: z.number().int().min(1) }))
  .handler(async ({ data, context: { user } }) => {
    await markNewsSeen(env.DB, user.id, data.id);
    return { ok: true };
  });

/** Emails an invite. Returns a note for the owner if the email could not be sent. */
async function sendInvite(to: string, by: string): Promise<string | null> {
  const { site, origin } = requestOrigin();
  const now = Date.now();
  const note = `The account is ready, but the invite email could not be sent. Tell ${to} to sign in at ${site}/sign-in with that address.`;
  if (!(await allowEmail(env.DB, now))) return note;
  try {
    await mailerFor(env, { dev: import.meta.env.DEV === true })(inviteMail(to, site, env.ORG_NAME, by));
    return null;
  } catch (error) {
    console.error("Invite email failed:", error instanceof Error ? error.message : "unknown error");
    await logEvent(env.DB, { kind: "email_failed", email: to, actor: by, origin }, now);
    return note;
  }
}

/** The Accounts page: everyone with an account and the sign-in log. Staff get nothing. */
export const getAccounts = createServerFn()
  .middleware([ensureUserMiddleware])
  .handler(async ({ context: { user } }) => {
    if (!isOwner(user)) return { allowed: false as const };
    const now = Date.now();
    return {
      allowed: true as const,
      me: user.id,
      now,
      accounts: await listAccounts(env.DB, now),
      events: await listEvents(env.DB),
    };
  });

/**
 * The Usage panel on the Accounts page: storage and conversion time per site. Owner only.
 * It reads the saved counts (src/server/usage.ts); nothing is listed in the bucket here.
 */
export const getUsage = createServerFn()
  .middleware([ensureOwnerMiddleware])
  .handler(async () => ({ sites: await siteUsage(env.DB) }));

/**
 * "Refresh now": recounts what a few sites store (the ones never counted, then the oldest
 * counts) and answers with the panel's figures. Owner only.
 */
export const refreshUsageNow = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .handler(async () => {
    const done = await refreshUsage(env.DB, env.files, REFRESH_NOW);
    return { refreshed: done.sites, sites: await siteUsage(env.DB) };
  });

const id = z.object({ id: z.string().min(1).max(100) });
const role = z.enum(["owner", "staff"]);

export const inviteAccount = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(z.object({ email: z.string().max(254), name: z.string().trim().max(80).default(""), role }))
  .handler(async ({ data, context: { user } }) => {
    const email = normalizeEmail(data.email);
    if (!email) throw new Error("That doesn't look like an email address.");
    await invite(env.DB, user, { email, name: data.name, role: data.role }, requestOrigin().origin, Date.now());
    return { note: await sendInvite(email, user.email) };
  });

export const resendInvite = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(id)
  .handler(async ({ data, context: { user } }) => {
    const account = await renewInvite(env.DB, user, data.id, requestOrigin().origin, Date.now());
    return { note: await sendInvite(account.email, user.email) };
  });

export const setAccountRole = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(id.extend({ role }))
  .handler(async ({ data, context: { user } }) => {
    await setRole(env.DB, user, data.id, data.role, requestOrigin().origin, Date.now());
    return { ok: true };
  });

export const setAccountEnabled = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(id.extend({ enabled: z.boolean() }))
  .handler(async ({ data, context: { user } }) => {
    await setEnabled(env.DB, user, data.id, data.enabled, requestOrigin().origin, Date.now());
    return { ok: true };
  });

export const removeAccount = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(id)
  .handler(async ({ data, context: { user } }) => {
    await remove(env.DB, user, data.id, requestOrigin().origin, Date.now());
    return { ok: true };
  });

export const signOutAccount = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(id)
  .handler(async ({ data, context: { user } }) => {
    await signOutEverywhere(env.DB, user, data.id, requestOrigin().origin, Date.now());
    return { ok: true };
  });
