// Who is signed in.
//
// A person signs in with a code sent to their email (src/server/signin.ts) and gets a session
// cookie. This file reads that cookie and names the person, and holds the local development
// stand-in.
//
// The stand-in signs in one made-up owner without a code, for work on this computer. It needs
// all four of these, so it cannot be switched on in a deployed copy:
//   1. the Vite dev server (`import.meta.env.DEV`; a build compiles this to false),
//   2. DEV_SIGN_IN_EMAIL set (in .dev.vars, which is never deployed), and
//   3. a request to this computer (localhost or a loopback address), and
//   4. no sign that the request came through a tunnel or proxy (forwarding headers).
// session.test.ts proves each one is required.
import { sessionUser } from "./signin";

/** owner: controls accounts and settings. staff: does site work. Both open every site. */
export type Role = "owner" | "staff";
export type AppUser = { id: string; email: string; role: Role };

type SessionEnv = { DB: D1Database; DEV_SIGN_IN_EMAIL?: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return LOCAL_HOSTS.has(h) || h.endsWith(".localhost");
}

const FORWARDING_HEADERS = ["forwarded", "x-forwarded-for", "x-real-ip", "cf-ray"];

/**
 * Whether a tunnel or proxy passed this request on. The dev server itself adds two headers to
 * every request, naming this computer: CF-Connecting-IP (a loopback address) and
 * X-Forwarded-Host (the local address). Any other value in those, or any other forwarding
 * header, means the request came from somewhere else.
 */
export function wasForwarded(headers: Headers): boolean {
  if (FORWARDING_HEADERS.some((name) => headers.has(name))) return true;
  const ip = headers.get("cf-connecting-ip");
  if (ip !== null && !["127.0.0.1", "::1"].includes(ip.trim())) return true;
  const host = headers.get("x-forwarded-host");
  if (host !== null && !isLocalHost(host.trim().replace(/:\d+$/, ""))) return true;
  return false;
}

/** The development stand-in user, or null unless every condition above holds. */
export function devUser(opts: {
  dev: boolean;
  email: string | undefined;
  hostname: string;
  /** The request carries a forwarding header: it came through a tunnel or proxy. */
  forwarded: boolean;
}): AppUser | null {
  if (opts.dev !== true) return null;
  if (opts.forwarded !== false) return null;
  if (!isLocalHost(opts.hostname)) return null;
  const email = opts.email?.trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+$/.test(email)) return null;
  return { id: `dev:${email}`, email, role: "owner" };
}

// ---------- cookies
//
// Three cookies, all hidden from page scripts and kept to this copy's exact address:
//   session  who is signed in (30 days per device)
//   signin   set when a browser asks for a code; only that browser can try the code (15 minutes)
//   device   set after a sign-in; marks a browser the person has used before (see signin.ts)

type CookieKind = "session" | "signin" | "device";
const COOKIE_MAX_AGE: Record<CookieKind, number> = {
  /** As long as the longest session; the server decides when a session ends. */
  session: 90 * 24 * 60 * 60,
  signin: 15 * 60,
  /** The longest browsers keep a cookie. */
  device: 400 * 24 * 60 * 60,
};

/**
 * A cookie's name. `__Host-` makes the browser keep it to this exact address, over HTTPS
 * only: a sibling subdomain can neither read nor set it. Plain http exists only on a local
 * development address, where browsers refuse that prefix, so a second name is used there.
 */
function cookieName(url: URL, kind: CookieKind): string {
  return url.protocol === "http:" && isLocalHost(url.hostname) ? `sf_${kind}` : `__Host-sf_${kind}`;
}

export function sessionCookieName(url: URL): string {
  return cookieName(url, "session");
}

/** The value of one of this copy's cookies on a request, or null. */
export function readCookie(request: Request, kind: CookieKind): string | null {
  const name = cookieName(new URL(request.url), kind);
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim() || null;
  }
  return null;
}

/** The Set-Cookie value that stores one of this copy's cookies; an empty value clears it. */
export function writeCookie(url: URL, kind: CookieKind, value: string): string {
  const name = cookieName(url, kind);
  const secure = name.startsWith("__Host-") ? "; Secure" : "";
  return `${name}=${value}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${value ? COOKIE_MAX_AGE[kind] : 0}`;
}

/** The session token this request carries, or null. */
export function sessionToken(request: Request): string | null {
  return readCookie(request, "session");
}

/** The Set-Cookie value that stores a session token; an empty token clears the cookie. */
export function sessionCookie(url: URL, token: string): string {
  return writeCookie(url, "session", token);
}

/** The signed-in user of this request, or null. */
export async function currentUser(request: Request, env: SessionEnv): Promise<AppUser | null> {
  const user = await sessionUser(env.DB, sessionToken(request), Date.now());
  if (user) return user;
  return devUser({
    dev: import.meta.env.DEV === true,
    email: env.DEV_SIGN_IN_EMAIL,
    hostname: new URL(request.url).hostname,
    forwarded: wasForwarded(request.headers),
  });
}
