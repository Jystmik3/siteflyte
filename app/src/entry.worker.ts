import tanstackEntry from "@tanstack/react-start/server-entry";
import { handleAuth } from "./server/authRoutes";
import { CLAIM_PATH, handleConverterClaim } from "./server/converter";
import { newNonce, withAppCsp, withNonce } from "./server/csp";
import { handleData } from "./server/data";
import { gate } from "./server/gate";
import { withSecurityHeaders } from "./server/headers";
import { isPaused, pausedResponse } from "./server/pause";
import { currentUser, isLocalHost } from "./server/session";
import { runSweep } from "./server/sweep";
import { handleHealth } from "./server/version";

// Every request the asset server doesn't answer comes here. What is open without signing in:
//   /health                       an uptime check: the build (commit, converter protocol,
//                                 newest migration); says nothing about sites or people
//   POST /converter/claim         the flight converter, checked by its signature (CONVERTER_KEY)
//   /s/<token>, /s/<token>/...    share links, checked by their token on every request
//   POST /auth/code, /auth/verify asking for a sign-in code and entering it (src/server/authRoutes.ts)
//   GET /sign-in                  the sign-in page
// Everything else needs a signed-in person (src/server/session.ts).
// A paused copy (src/server/pause.ts) answers only /health and the converter; everything else,
// share links and sign-in included, gets a "paused" notice.
// Flight data and share links are answered before the React app: they are byte ranges out
// of R2, not pages.
// Once a day a Cron Trigger (wrangler.jsonc "triggers") runs the clean-up in src/server/sweep.ts.
type Env = Cloudflare.Env;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return withSecurityHeaders(await route(request, env, ctx));
    } catch (error) {
      console.error(error);
      return withSecurityHeaders(new Response("Something went wrong.", { status: 500 }));
    }
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // A paused copy keeps everything as it was, its trash included (src/server/pause.ts).
    ctx.waitUntil(isPaused(env.DB).then((paused) => (paused ? undefined : runSweep(env))));
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (pathname === "/health") return handleHealth(env);
  // Plain http is only for a local development address: the session cookie needs HTTPS.
  if (url.protocol === "http:" && !isLocalHost(url.hostname)) {
    url.protocol = "https:";
    return Response.redirect(url.toString(), 308);
  }
  if (pathname === CLAIM_PATH) {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    return handleConverterClaim(request, env);
  }
  // A paused copy (src/server/pause.ts) answers everything else with a notice.
  if (await isPaused(env.DB)) return pausedResponse(request, env);
  const user = await currentUser(request, env);
  const auth = await handleAuth(request, env, user, (work) => ctx.waitUntil(work));
  if (auth) return auth;
  const data = await handleData(request, env, user, (work) => ctx.waitUntil(work));
  if (data) return data;
  const refused = gate(request, user);
  if (refused) return refused;
  // A page: rendered with a fresh nonce, which its Content-Security-Policy then names
  // (src/server/csp.ts).
  const nonce = newNonce();
  const page = await withNonce(nonce, () => tanstackEntry.fetch(request));
  return withAppCsp(noStore(page), nonce, { dev: import.meta.env.DEV === true });
}

/** Signed-in pages and their data are never kept by a shared cache or the back button. */
function noStore(response: Response): Response {
  if (response.headers.has("cache-control")) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
