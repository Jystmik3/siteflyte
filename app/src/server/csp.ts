// The Content-Security-Policy for the app's own pages (sign-in, sites, Manage, Accounts, guide).
//
// It tells the browser what a page may load and run, so that text which somehow got onto a
// page as markup still cannot run as a script or send data elsewhere:
//   - scripts: this copy's own files, plus inline scripts carrying this response's nonce (a
//     random value made per request; the framework's start-up scripts and the theme script
//     carry it). Nothing else inline runs.
//   - requests (fetch): this copy only.
//   - images: this copy, and OpenStreetMap tiles for the sites map.
//   - no plugins, no framing, forms post only to this copy.
// Styles allow inline `style` attributes: components set them, and they cannot run code.
//
// The viewer's pages are static files with their own policy in public/_headers.
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<string>();

/** A fresh nonce: 16 random bytes, base64. */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

/** Runs `work` (rendering a page) with `nonce` readable by `pageNonce()` all the way through. */
export function withNonce<T>(nonce: string, work: () => T): T {
  return store.run(nonce, work);
}

/** The nonce of the page being rendered, or undefined outside a page render. */
export function pageNonce(): string | undefined {
  return store.getStore();
}
// src/router.tsx also runs in the browser, so it cannot import this file (node:async_hooks).
// It reads the nonce through this global instead; in a browser the global does not exist.
(globalThis as { __siteflytePageNonce?: () => string | undefined }).__siteflytePageNonce = pageNonce;

export function appCsp(nonce: string, opts: { dev: boolean }): string {
  // The dev server injects its own inline scripts, uses eval for hot reload and a websocket.
  const script = opts.dev
    ? `'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'`
    : `'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`;
  return [
    `default-src 'self'`,
    `script-src ${script}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob: https://tile.openstreetmap.org`,
    `media-src 'self' blob:`,
    `font-src 'self' data:`,
    `connect-src 'self'${opts.dev ? " ws: wss:" : ""}`,
    `worker-src 'self' blob:`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ].join("; ");
}

/** The same response with the page policy set, if it is an HTML page without one. */
export function withAppCsp(response: Response, nonce: string, opts: { dev: boolean }): Response {
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) return response;
  if (response.headers.has("content-security-policy")) return response;
  const headers = new Headers(response.headers);
  headers.set("content-security-policy", appCsp(nonce, opts));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
