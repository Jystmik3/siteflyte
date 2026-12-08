// Which requests may reach the app's pages and server functions.
export const SIGN_IN_PATH = "/sign-in";

/**
 * The answer for a request that may not reach the app's pages, or null when it may.
 * Signed out, only GET /sign-in passes; everything else is sent there (pages) or refused.
 */
export function gate(request: Request, user: unknown): Response | null {
  const url = new URL(request.url);
  const isSignIn = url.pathname === SIGN_IN_PATH && request.method === "GET";
  if (user) return isSignIn ? redirect(new URL("/", url)) : null;
  if (isSignIn) return null;
  const wantsPage = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
  if (!wantsPage)
    return new Response("Sign in to continue.", { status: 401, headers: { "cache-control": "no-store" } });
  const to = new URL(SIGN_IN_PATH, url);
  // Where to go after signing in: a path on this copy only, never another address.
  const next = url.pathname + url.search;
  if (next !== "/" && isSafeNext(next)) to.searchParams.set("next", next);
  return redirect(to);
}

/** Whether `next` is a plain path on this copy (not "//other.site", not a full address). */
export function isSafeNext(next: string): boolean {
  return /^\/(?![/\\])[A-Za-z0-9\-._~/?&=%$]*$/.test(next) && next.length <= 300;
}

function redirect(to: URL): Response {
  return new Response(null, { status: 302, headers: { location: to.toString(), "cache-control": "no-store" } });
}
