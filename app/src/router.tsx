import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  // On the server, each page render has a nonce for its inline scripts (src/server/csp.ts).
  // The framework puts it on the scripts it writes. In the browser there is none.
  const nonce = (globalThis as { __siteflytePageNonce?: () => string | undefined }).__siteflytePageNonce?.();
  return createRouter({ routeTree, scrollRestoration: true, ...(nonce ? { ssr: { nonce } } : {}) });
}
