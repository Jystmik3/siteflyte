import tanstackEntry from "@tanstack/react-start/server-entry";
import { CLAIM_PATH, handleConverterClaim } from "./server/converter";
import { handleData } from "./server/data";
import { withSecurityHeaders } from "./server/headers";
import { currentUser } from "./server/session";

// Every request the asset server doesn't answer comes here. What is open without signing in:
//   /health                       an uptime check; says nothing about the copy
//   POST /converter/claim         the flight converter, checked by its signature (CONVERTER_KEY)
//   /s/<token>, /s/<token>/...    share links, checked by their token on every request
// Everything else needs a signed-in person (src/server/session.ts).
// Flight data and share links are answered before the React app: they are byte ranges out
// of R2, not pages.
type Env = Cloudflare.Env;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return withSecurityHeaders(await route(request, env));
    } catch (error) {
      console.error(error);
      return withSecurityHeaders(new Response("Something went wrong.", { status: 500 }));
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return Response.json({ ok: true });
  if (pathname === CLAIM_PATH) {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    return handleConverterClaim(request, env);
  }
  const user = await currentUser(request, env);
  const data = await handleData(request, env, user);
  if (data) return data;
  if (!user) return signedOut(request);
  return tanstackEntry.fetch(request);
}

/** Until sign-in is built, a signed-out visitor gets a plain page instead of the app. */
function signedOut(request: Request): Response {
  const wantsPage = (request.headers.get("accept") ?? "").includes("text/html");
  if (!wantsPage) return new Response("Sign in to continue.", { status: 401 });
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SiteFlyte</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;line-height:1.5"><h1 style="font-size:1.25rem">SiteFlyte</h1><p>Signing in is not available on this copy yet. If someone sent you a link to a site, open that link directly.</p></body></html>`,
    { status: 401, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}
