// Who is signed in.
//
// Real sign-in (an emailed code, owner and staff accounts) is not built yet. Until it is, the
// only way to be signed in is the local development stand-in below, and a built or deployed
// copy has no signed-in pages at all: share links are the only way in.
//
// The stand-in needs all three of these, so it cannot be switched on in a deployed copy:
//   1. the Vite dev server (`import.meta.env.DEV`; a build compiles this to false),
//   2. DEV_SIGN_IN_EMAIL set (in .dev.vars, which is never deployed), and
//   3. a request to this computer (localhost or a loopback address), and
//   4. no sign that the request came through a tunnel or proxy (forwarding headers).
// session.test.ts proves each one is required.

/** owner: controls accounts and settings. staff: does site work. Both open every site. */
export type Role = "owner" | "staff";
export type AppUser = { id: string; email: string; role: Role };

type SessionEnv = { DEV_SIGN_IN_EMAIL?: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return LOCAL_HOSTS.has(h) || h.endsWith(".localhost");
}

const FORWARDING_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "cf-connecting-ip", "cf-ray"];

/** Whether a tunnel or proxy passed this request on (a direct local request has none of these). */
export function wasForwarded(headers: Headers): boolean {
  return FORWARDING_HEADERS.some((name) => headers.has(name));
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

/** The signed-in user of this request, or null. */
export async function currentUser(request: Request, env: SessionEnv): Promise<AppUser | null> {
  return devUser({
    dev: import.meta.env.DEV === true,
    email: env.DEV_SIGN_IN_EMAIL,
    hostname: new URL(request.url).hostname,
    forwarded: wasForwarded(request.headers),
  });
}
