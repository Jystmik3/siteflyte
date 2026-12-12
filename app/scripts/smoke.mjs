// A quick outside check of a deployed copy, without signing in:
//   node scripts/smoke.mjs https://portal.example.com
// It asks the copy for a few things anyone on the internet can ask for, and checks the answers:
//   /health                         answers ok
//   the home page                   sends a signed-out browser to the sign-in page
//   the sign-in page                carries the security headers and a Content-Security-Policy
//   a made-up share link            404, kept out of search engines and caches
//   a flight file, no session       refused
// Prints one line per check and exits 1 when any fails. Only reads; changes nothing.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

/** Headers every answer of the Worker carries (src/server/headers.ts). */
export const SECURITY_HEADERS = {
  "x-content-type-options": /^nosniff$/i,
  "x-frame-options": /^deny$/i,
  "referrer-policy": /\S/,
  "strict-transport-security": /max-age=\d+/i,
  "permissions-policy": /\S/,
};

const missingHeaders = (res) =>
  Object.entries(SECURITY_HEADERS)
    .filter(([name, ok]) => !ok.test(res.headers.get(name) ?? ""))
    .map(([name]) => name);

/**
 * Runs every check against `base` (the copy's address). Returns
 * [{ name, ok, detail }], one per check; never throws for a check that fails.
 */
export async function smoke(
  base,
  { fetch: get = fetch, timeoutMs = 15_000 } = {},
) {
  const origin = new URL(base).origin;
  const ask = (path, headers = {}) =>
    get(new URL(path, origin), {
      redirect: "manual",
      headers: { "user-agent": "siteflyte-smoke", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  const results = [];
  const check = async (name, run) => {
    try {
      const problem = await run();
      results.push({ name, ok: !problem, detail: problem || "" });
    } catch (e) {
      results.push({
        name,
        ok: false,
        detail: `no answer (${e?.cause?.message ?? e?.message ?? e})`,
      });
    }
  };

  await check("/health answers ok", async () => {
    const res = await ask("/health");
    if (res.status !== 200) return `answered ${res.status}`;
    let body;
    try {
      body = await res.json();
    } catch {
      return "did not answer JSON";
    }
    return body?.ok === true
      ? null
      : `answered ${JSON.stringify(body).slice(0, 200)}`;
  });

  await check(
    "the home page sends a signed-out browser to sign in",
    async () => {
      const res = await ask("/", { accept: "text/html" });
      await res.body?.cancel();
      if (res.status < 300 || res.status > 399)
        return `answered ${res.status}, not a redirect`;
      const to = new URL(res.headers.get("location") ?? "", origin);
      if (to.origin !== origin || to.pathname !== "/sign-in")
        return `redirects to ${to}`;
      const missing = missingHeaders(res);
      return missing.length ? `missing headers: ${missing.join(", ")}` : null;
    },
  );

  await check("the sign-in page carries the security headers", async () => {
    const res = await ask("/sign-in", { accept: "text/html" });
    await res.body?.cancel();
    if (res.status !== 200) return `answered ${res.status}`;
    const missing = missingHeaders(res);
    if (!/default-src/i.test(res.headers.get("content-security-policy") ?? ""))
      missing.push("content-security-policy");
    return missing.length ? `missing headers: ${missing.join(", ")}` : null;
  });

  await check(
    "a made-up share link is 404, private and not indexed",
    async () => {
      const token = randomBytes(24).toString("base64url");
      const res = await ask(`/s/${token}`, { accept: "text/html" });
      await res.body?.cancel();
      const problems = [];
      if (res.status !== 404) problems.push(`answered ${res.status}`);
      if (!/noindex/i.test(res.headers.get("x-robots-tag") ?? ""))
        problems.push("no x-robots-tag noindex");
      if (
        (res.headers.get("cache-control") ?? "").replace(/\s+/g, "") !==
        "private,no-store"
      )
        problems.push(
          `cache-control is "${res.headers.get("cache-control") ?? ""}", not "private, no-store"`,
        );
      problems.push(...missingHeaders(res).map((h) => `missing ${h}`));
      return problems.join("; ") || null;
    },
  );

  await check("a flight file without a session is refused", async () => {
    const res = await ask("/data/abcd/20260101/flight.json");
    await res.body?.cancel();
    return [401, 403, 404].includes(res.status)
      ? null
      : `answered ${res.status}`;
  });

  return results;
}

/** The report's text and whether everything passed. */
export function report(base, results) {
  const failed = results.filter((r) => !r.ok);
  const lines = results.map(
    (r) =>
      `  ${r.ok ? "ok  " : "FAIL"}  ${r.name}${r.detail ? `: ${r.detail}` : ""}`,
  );
  lines.push(
    failed.length
      ? `\n${failed.length} of ${results.length} checks failed on ${base}.`
      : `\nAll ${results.length} checks passed on ${base}.`,
  );
  return { text: lines.join("\n"), ok: failed.length === 0 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  let url;
  try {
    url = new URL(base ?? "");
  } catch {}
  if (!url || !/^https?:$/.test(url.protocol)) {
    console.error("Usage: node scripts/smoke.mjs https://<the copy's address>");
    process.exit(2);
  }
  const { text, ok } = report(url.origin, await smoke(url.origin));
  console.log(text);
  process.exit(ok ? 0 : 1);
}
