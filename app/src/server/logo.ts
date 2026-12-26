import { fromOwnPage } from "./http";

/*
 * A site's client logo (for example the GC's), shown in the viewer's header next to SiteFlyte.
 * One per site, in R2 beside the flights.
 *
 *   GET    <base>/logo            everyone who can open the site (share links too)
 *   PUT    /data/<code>/logo      signed-in staff: SVG, PNG, JPG or WebP
 *   DELETE /data/<code>/logo      managers
 *
 * site.json carries `logo`: the upload time, which the viewer puts in ?v= so a new logo shows
 * at once. An SVG is checked for anything that could run or load (scripts, event handlers,
 * outside links) and is served with a sandboxing CSP, so even opened on its own it can't act.
 */

type Env = { files: R2Bucket };
export type LogoAccess = { code: string; admin: boolean };

export const MAX_LOGO_BYTES = 512 * 1024;

const TYPES = {
  "image/svg+xml": "svg",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
} as const;
type LogoType = keyof typeof TYPES;

export const logoKey = (code: string) => `sites/${code.toLowerCase()}/brand/logo`;

/** The logo's content type, or null if it isn't one we take. */
export function logoType(contentType: string): LogoType | null {
  const t = contentType.split(";")[0].trim().toLowerCase();
  return t in TYPES ? (t as LogoType) : null;
}

/** Whether the bytes are what the content type says (a renamed file is refused). */
export function matchesType(type: LogoType, bytes: Uint8Array): boolean {
  const at = (i: number, ...b: number[]) => b.every((v, j) => bytes[i + j] === v);
  switch (type) {
    case "image/png":
      return at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg":
      return at(0, 0xff, 0xd8, 0xff);
    case "image/webp":
      return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
    case "image/svg+xml":
      return /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096)));
  }
}

// Things an SVG logo never needs and that could run code or load something from elsewhere.
// This list is a first filter, not the protection: the logo shows in an <img> (no scripts, no
// loads) and is served with a sandboxing CSP, which hold even for a file that slips past it.
const SVG_REFUSED: [RegExp, string][] = [
  [/<(?:[\w-]+:)?script/i, "a script"],
  [/\son[a-z]+\s*=/i, "an event handler"],
  [/javascript:/i, "a javascript: link"],
  [/<(?:[\w-]+:)?foreignObject/i, "embedded HTML"],
  [/<(?:[\w-]+:)?(iframe|embed|object|audio|video)\b/i, "embedded content"],
  // A plain DOCTYPE line (older Illustrator exports) is fine; one with entities is not.
  [/<!ENTITY|<!DOCTYPE[^>]*\[/i, "a DOCTYPE with entities"],
  [/@import|@\\/i, "a style import"],
  // Animations that rewrite a link.
  [/attributeName\s*=\s*["']?(?:xlink:)?href/i, "an animated link"],
  // Links and images may only point inside the file (#id) or be inline data images.
  [/\b(?:xlink:)?href\s*=\s*(?!["']?\s*(?:#|data:image\/(?:png|jpeg|gif|webp);))/i, "a link to another file"],
  [/url\(\s*(?!["']?\s*(?:#|data:image\/(?:png|jpeg|gif|webp);))/i, "a link to another file"],
];

/** Why an SVG can't be a logo, or null if it can. */
export function svgProblem(svg: string): string | null {
  for (const [re, what] of SVG_REFUSED) if (re.test(svg)) return `The SVG contains ${what}.`;
  return null;
}

export async function handleLogo(
  request: Request,
  env: Env,
  access: LogoAccess,
  rest: string[],
): Promise<Response> {
  if (rest.length !== 0) return text("Not found", 404);
  const key = logoKey(access.code);
  const method = request.method;

  if (method === "GET" || method === "HEAD") {
    const obj = method === "HEAD" ? await env.files.head(key) : await env.files.get(key);
    if (!obj) return text("Not found", 404);
    return new Response("body" in obj ? (obj as R2ObjectBody).body : null, {
      headers: {
        "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
        "content-length": String(obj.size),
        etag: obj.httpEtag,
        // The viewer asks for ?v=<upload time>, so a replaced logo is a new URL.
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
      },
    });
  }

  if (method !== "PUT" && method !== "DELETE") return text("Method not allowed", 405);
  if (!access.admin) return text("Only the site's managers can change its logo.", 403);
  if (!fromOwnPage(request)) return text("Forbidden", 403);

  if (method === "DELETE") {
    await env.files.delete(key);
    return Response.json({ ok: true });
  }

  const type = logoType(request.headers.get("content-type") ?? "");
  if (!type) return text("Expected an SVG, PNG, JPG or WebP image.", 415);
  const bytes = await readCapped(request, MAX_LOGO_BYTES);
  if (bytes === "too-large") return text("The logo is over 512 KB.", 413);
  if (!bytes.byteLength) return text("The file is empty.", 400);
  if (!matchesType(type, bytes)) return text(`That file isn't a real ${TYPES[type].toUpperCase()}.`, 400);
  if (type === "image/svg+xml") {
    const problem = svgProblem(new TextDecoder().decode(bytes));
    if (problem) return text(`${problem} Save it as a plain SVG or a PNG and try again.`, 400);
  }
  await env.files.put(key, bytes, { httpMetadata: { contentType: type } });
  return Response.json({ ok: true });
}

/** When the site's logo was uploaded (for ?v=), or null if it has none. */
export async function logoVersion(env: Env, code: string): Promise<string | null> {
  const head = await env.files.head(logoKey(code));
  return head ? String(head.uploaded.getTime()) : null;
}

async function readCapped(request: Request, max: number): Promise<Uint8Array | "too-large"> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return "too-large";
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return "too-large";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

function text(message: string, status: number) {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}
