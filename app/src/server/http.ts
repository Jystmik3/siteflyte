/**
 * Reads a JSON request body of at most `maxBytes`, counting the bytes as they stream in, so a
 * body without a Content-Length (chunked) can't get past the cap. Returns the parsed value, or a
 * Response to send back: 415 not JSON, 413 too large, 400 bad JSON.
 */
export async function readJson(request: Request, maxBytes: number): Promise<unknown | Response> {
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json"))
    return text("Expected JSON", 415);
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return text("Too large", 413);
  if (!request.body) return text("Bad JSON", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return text("Too large", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return text("Bad JSON", 400);
  }
}

/**
 * Whether a write came from one of the portal's own pages (audit F-01). Browsers send
 * Sec-Fetch-Site on every request and Origin on every POST/PUT/PATCH/DELETE, and a page can't
 * forge either. A request that has neither is refused rather than trusted, and a sibling app on
 * another subdomain of the same domain ("same-site") is refused too.
 */
export function fromOwnPage(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) return false;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null) return fetchSite === "same-origin";
  return origin !== null;
}

function text(message: string, status: number) {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}
