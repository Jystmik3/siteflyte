import { describe, expect, it } from "vitest";
import { appCsp, newNonce, pageNonce, withAppCsp, withNonce } from "./csp";

describe("the page policy", () => {
  it("runs only this copy's scripts and inline scripts with this response's nonce", () => {
    const csp = appCsp("abc123", { dev: false });
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).not.toMatch(/script-src[^;]* 'unsafe-eval'/);
    expect(csp).not.toMatch(/script-src[^;]*https:/);
  });

  it("keeps requests, forms and framing to this copy", () => {
    const csp = appCsp("n", { dev: false });
    for (const rule of ["default-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"])
      expect(csp.split("; ")).toContain(rule);
  });

  it("is looser only on the dev server", () => {
    expect(appCsp("n", { dev: true })).toContain("'unsafe-inline' 'unsafe-eval'");
    expect(appCsp("n", { dev: true })).not.toContain("nonce-");
  });

  it("goes on HTML pages only, and leaves a policy that is already set", () => {
    const page = withAppCsp(new Response("<p>", { headers: { "content-type": "text/html; charset=utf-8" } }), "n1", { dev: false });
    expect(page.headers.get("content-security-policy")).toContain("'nonce-n1'");
    const data = withAppCsp(Response.json({}), "n1", { dev: false });
    expect(data.headers.has("content-security-policy")).toBe(false);
    const own = withAppCsp(new Response("", { headers: { "content-type": "text/html", "content-security-policy": "sandbox" } }), "n1", { dev: false });
    expect(own.headers.get("content-security-policy")).toBe("sandbox");
  });

  it("makes a different nonce each time, readable while the page renders", async () => {
    expect(newNonce()).not.toBe(newNonce());
    expect(newNonce()).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(pageNonce()).toBeUndefined();
    const seen = await withNonce("n2", async () => {
      await Promise.resolve();
      return pageNonce();
    });
    expect(seen).toBe("n2");
  });
});
