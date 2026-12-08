// The sign-in routes. All are POST, JSON, and only from this copy's own pages (fromOwnPage):
//   /auth/code      { email }          asks for a code; the answer never says if the email has an account
//   /auth/verify    { email, code }    checks a code; a right one sets the session cookie
//   /auth/sign-out  { everywhere? }    ends this session, or every session of the signed-in person
import { type EmailEnv, type Mailer, codeMail, mailerFor } from "./email";
import { fromOwnPage, readJson } from "./http";
import { type AppUser, sessionCookie, sessionToken } from "./session";
import {
  addressKey,
  allowCodeRequest,
  allowCodeTry,
  coarseOrigin,
  endAllSessions,
  endSession,
  issueCode,
  logEvent,
  normalizeEmail,
  verifyCode,
} from "./signin";

type Env = EmailEnv & { DB: D1Database };
/** Work that finishes after the answer has gone out (the Worker's `ctx.waitUntil`). */
type After = (work: Promise<unknown>) => void;

const BODY_LIMIT = 1024;
const TOO_MANY_REQUESTS = "Too many code requests for now. Try again later.";
const TOO_MANY_TRIES = "Too many tries. Wait 15 minutes, then try again.";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export async function handleAuth(
  request: Request,
  env: Env,
  user: AppUser | null,
  after: After,
  opts: { mailer?: Mailer; now?: number } = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return null;
  if (!["/auth/code", "/auth/verify", "/auth/sign-out"].includes(url.pathname)) return json({ error: "Not found" }, 404);
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!fromOwnPage(request)) return json({ error: "Forbidden" }, 403);
  const body = await readJson(request, BODY_LIMIT);
  if (body instanceof Response) return body;
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  const now = opts.now ?? Date.now();
  const address = addressKey(request.headers);
  const origin = coarseOrigin(request.headers, (request as { cf?: { country?: unknown } }).cf?.country);

  if (url.pathname === "/auth/sign-out") {
    if (input.everywhere === true && user) {
      await endAllSessions(env.DB, user);
      await logEvent(env.DB, { kind: "sign_out_everywhere", email: user.email, origin }, now);
    } else {
      await endSession(env.DB, sessionToken(request));
      if (user) await logEvent(env.DB, { kind: "sign_out", email: user.email, origin }, now);
    }
    return json({ ok: true }, 200, { "set-cookie": sessionCookie(url, "") });
  }

  const email = normalizeEmail(input.email);
  if (!email) return json({ error: "Enter your email address." }, 400);

  if (url.pathname === "/auth/code") {
    if (!(await allowCodeRequest(env.DB, email, address, now))) return json({ error: TOO_MANY_REQUESTS }, 429);
    // Everything that depends on whether the email has an account happens after the answer
    // has gone out, so neither the answer nor how long it took gives that away.
    after(sendCode(env, email, url.origin, origin, now, opts.mailer));
    return json({ ok: true });
  }

  // /auth/verify
  if (!(await allowCodeTry(env.DB, address, now))) return json({ error: TOO_MANY_TRIES }, 429);
  const code = typeof input.code === "string" ? input.code.replace(/[\s-]/g, "") : "";
  const result = await verifyCode(env.DB, email, code, origin, now, (work) => {
    after(work.catch(() => {}));
  });
  if (!result) return json({ error: "That code didn't work. Check it, or ask for a new one." }, 400);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(url, result.token) });
}

async function sendCode(env: Env, email: string, siteOrigin: string, origin: string, now: number, mailer?: Mailer) {
  try {
    const issued = await issueCode(env.DB, email, origin, now);
    if (!issued) return;
    const send = mailer ?? mailerFor(env, { dev: import.meta.env.DEV === true });
    try {
      await send(codeMail(email, issued.code, siteOrigin, env.ORG_NAME));
    } catch (error) {
      // The error names the cause (settings, the provider's status), never the code.
      console.error("Sign-in email failed:", error instanceof Error ? error.message : "unknown error");
      await logEvent(env.DB, { kind: "email_failed", email, origin }, now);
    }
  } catch (error) {
    console.error("Sign-in code request failed:", error instanceof Error ? error.message : "unknown error");
  }
}
