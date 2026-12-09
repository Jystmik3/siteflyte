// The sign-in routes. All are POST, JSON, and only from this copy's own pages (fromOwnPage):
//   /auth/code      { email }          asks for a code; the answer never says if the email has an account
//   /auth/verify    { email, code }    checks a code; a right one sets the session cookie
// Asking for a code sets a short-lived "sign-in" cookie, and the emailed code can be tried only
// by the browser that holds it (see signin.ts for why).
//   /auth/sign-out  { everywhere? }    ends this session, or every session of the signed-in person
import { type EmailEnv, type Mailer, codeMail, mailerFor } from "./email";
import { fromOwnPage, readJson } from "./http";
import { type AppUser, readCookie, sessionCookie, sessionToken, writeCookie } from "./session";
import {
  addressKey,
  allowCodeRequest,
  allowCodeTry,
  coarseOrigin,
  endAllSessions,
  endSession,
  isToken,
  issueCode,
  logEvent,
  newToken,
  normalizeEmail,
  sha256Hex,
  verifyCode,
} from "./signin";

type Env = EmailEnv & { DB: D1Database };
/** Work that finishes after the answer has gone out (the Worker's `ctx.waitUntil`). */
type After = (work: Promise<unknown>) => void;

const BODY_LIMIT = 1024;
const TOO_MANY_REQUESTS = "Too many code requests for now. Try again later.";
const TOO_MANY_TRIES = "Too many tries. Wait 15 minutes, then try again.";
const WRONG_CODE =
  "That code didn't work. Check it, or ask for a new one. Enter it in the same browser you asked from.";

function json(body: unknown, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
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
    return json({ ok: true }, 200, [sessionCookie(url, "")]);
  }

  const email = normalizeEmail(input.email);
  if (!email) return json({ error: "Enter your email address." }, 400);

  // The sign-in cookie names the browser that asks for a code; only it can try that code.
  const held = readCookie(request, "signin");

  if (url.pathname === "/auth/code") {
    const allowed = await allowCodeRequest(env.DB, email, address, now, readCookie(request, "device"));
    if (!allowed.ok) return json({ error: TOO_MANY_REQUESTS }, 429);
    const signin = isToken(held) ? held : newToken();
    const by = { requester: await sha256Hex(signin), known: allowed.known };
    // Everything that depends on whether the email has an account happens after the answer
    // has gone out, so neither the answer nor how long it took gives that away.
    after(sendCode(env, email, url.origin, origin, now, by, opts.mailer));
    return json({ ok: true }, 200, [writeCookie(url, "signin", signin)]);
  }

  // /auth/verify
  if (!(await allowCodeTry(env.DB, address, now))) return json({ error: TOO_MANY_TRIES }, 429);
  const code = typeof input.code === "string" ? input.code.replace(/[\s-]/g, "") : "";
  const result = await verifyCode(env.DB, email, code, origin, now, {
    requester: isToken(held) ? await sha256Hex(held) : null,
    device: readCookie(request, "device"),
    later: (work) => {
      after(work.catch(() => {}));
    },
  });
  if (!result) return json({ error: WRONG_CODE }, 400);
  // A browser that was signed in as someone else: that session ends, rather than being left
  // alive in the database with no cookie pointing at it.
  await endSession(env.DB, sessionToken(request));
  const cookies = [sessionCookie(url, result.token), writeCookie(url, "signin", "")];
  if (result.device) cookies.push(writeCookie(url, "device", result.device));
  return json({ ok: true }, 200, cookies);
}

async function sendCode(
  env: Env,
  email: string,
  siteOrigin: string,
  origin: string,
  now: number,
  by: { requester: string; known: boolean },
  mailer?: Mailer,
) {
  try {
    const issued = await issueCode(env.DB, email, origin, now, by);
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
