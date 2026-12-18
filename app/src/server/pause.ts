// A paused copy (WET-54): turned off, for example for non-payment, with all its data kept.
// `pnpm copy:pause <name>` writes the one row of the copy_pause table and `pnpm copy:resume
// <name>` removes it; nothing else changes, so resuming brings every site, account and share
// link back as it was.
//
// While paused, everything the Worker answers gets a short "paused" notice: pages, sign-in,
// share links and all data alike. Still answered: GET /health (so the operator can see the
// copy is up), the flight converter's claims (a conversion already started can finish), and
// the static program files the asset server holds (they carry no data). The daily clean-up
// (src/server/sweep.ts) is skipped, so nothing in the trash is purged during a pause.
import { sourceUrl, viewerSettings } from "./settings";

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

type PauseEnv = Parameters<typeof viewerSettings>[0] & { DB: D1Database };

/** How long one Worker trusts what it last read, so a busy copy reads the table rarely. */
export const PAUSE_CACHE_MS = 15_000;

let cached: { at: number; paused: boolean; db: D1Database } | null = null;

/** Forgets what was last read (tests). */
export function forgetPause(): void {
  cached = null;
}

/**
 * Whether the copy is paused. A copy without the table yet (its migrations haven't run) is not
 * paused. When the read fails, the last answer this Worker had stands (so a passing database
 * error doesn't open a paused copy); with none, it counts as not paused: pausing must never
 * be what takes a working copy down.
 */
export async function isPaused(db: D1Database, now = Date.now()): Promise<boolean> {
  if (cached && cached.db === db && now - cached.at < PAUSE_CACHE_MS) return cached.paused;
  let paused = false;
  try {
    paused = Boolean(await db.prepare("SELECT 1 AS one FROM copy_pause LIMIT 1").first());
  } catch (error) {
    paused = /no such table/i.test(String(error)) ? false : (cached?.db === db ? cached.paused : false);
  }
  cached = { at: now, paused, db };
  return paused;
}

/** The answer every request gets while the copy is paused. */
export function pausedResponse(request: Request, env: PauseEnv): Response {
  const headers = { "cache-control": "no-store", "x-robots-tag": "noindex" };
  const wantsPage = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
  if (!wantsPage)
    return new Response("This SiteFlyte copy is paused.", {
      status: 503,
      headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
    });
  const { org, contact } = viewerSettings(env);
  const reach = [contact.name, contact.phone, contact.email].filter(Boolean).map(escapeHtml).join(", ");
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Paused</title></head>
<body>
<h1>This site is paused</h1>
<p>This SiteFlyte copy has been paused. Nothing has been deleted.</p>
<p>To turn it back on, contact ${escapeHtml(org)}${reach ? `: ${reach}` : ""}.</p>
<p><a href="${escapeHtml(sourceUrl(env))}">Source code</a></p>
</body>
</html>
`;
  return new Response(html, {
    status: 503,
    headers: {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
