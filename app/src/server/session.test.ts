import { describe, expect, it } from "vitest";
import { devUser, isLocalHost, sessionCookie, sessionCookieName, sessionToken, wasForwarded } from "./session";

const ok = { dev: true, email: "Dev@Example.com", hostname: "localhost", forwarded: false };

describe("devUser (the local sign-in stand-in)", () => {
  it("signs in the configured person on a local dev server", () => {
    expect(devUser(ok)).toEqual({ id: "dev:dev@example.com", email: "dev@example.com", role: "owner" });
    expect(devUser({ ...ok, hostname: "127.0.0.1" })).not.toBeNull();
    expect(devUser({ ...ok, hostname: "app.localhost" })).not.toBeNull();
  });

  it("is off in a built copy, whatever else is set", () => {
    expect(devUser({ ...ok, dev: false })).toBeNull();
    // Only a real `true` counts: a stray string or undefined does not.
    expect(devUser({ ...ok, dev: "true" as unknown as boolean })).toBeNull();
    expect(devUser({ ...ok, dev: undefined as unknown as boolean })).toBeNull();
  });

  it("is off on any deployed address, even with the variable set", () => {
    for (const hostname of [
      "example.siteflyte.app",
      "siteflyte.example.workers.dev",
      "localhost.example.com",
      "notlocalhost",
      "127.0.0.1.example.com",
      "10.0.0.5",
    ])
      expect(devUser({ ...ok, hostname })).toBeNull();
  });

  it("is off when the request came through a tunnel or proxy", () => {
    expect(devUser({ ...ok, forwarded: true })).toBeNull();
    expect(devUser({ ...ok, forwarded: undefined as unknown as boolean })).toBeNull();
    expect(wasForwarded(new Headers({ "x-forwarded-for": "203.0.113.5" }))).toBe(true);
    expect(wasForwarded(new Headers({ "cf-ray": "abc" }))).toBe(true);
    expect(wasForwarded(new Headers({ accept: "text/html" }))).toBe(false);
    // The dev server adds these two itself, naming this computer: they are not a proxy.
    expect(wasForwarded(new Headers({ "cf-connecting-ip": "127.0.0.1", "x-forwarded-host": "127.0.0.1:3001" }))).toBe(false);
    expect(wasForwarded(new Headers({ "cf-connecting-ip": "::1", "x-forwarded-host": "localhost:3001" }))).toBe(false);
    // Any other value in them is.
    expect(wasForwarded(new Headers({ "cf-connecting-ip": "203.0.113.5" }))).toBe(true);
    expect(wasForwarded(new Headers({ "cf-connecting-ip": "127.0.0.1, 203.0.113.5" }))).toBe(true);
    expect(wasForwarded(new Headers({ "x-forwarded-host": "demo.example.com" }))).toBe(true);
    expect(wasForwarded(new Headers({ "x-forwarded-host": "localhost.example.com:3001" }))).toBe(true);
    expect(wasForwarded(new Headers({ "cf-connecting-ip": "127.0.0.1", forwarded: "for=203.0.113.5" }))).toBe(true);
    expect(wasForwarded(new Headers({ "x-real-ip": "203.0.113.5" }))).toBe(true);
  });

  it("is off without an email", () => {
    for (const email of [undefined, "", "  ", "not-an-email"]) expect(devUser({ ...ok, email })).toBeNull();
  });
});

describe("isLocalHost", () => {
  it("takes loopback names only", () => {
    expect(isLocalHost("LOCALHOST")).toBe(true);
    expect(isLocalHost("[::1]")).toBe(true);
    expect(isLocalHost("evil-localhost")).toBe(false);
  });
});

describe("the session cookie", () => {
  const live = new URL("https://demo.example.com/sign-in");
  const local = new URL("http://127.0.0.1:3001/sign-in");

  it("is host-bound, HTTPS-only and hidden from scripts on a deployed copy", () => {
    const cookie = sessionCookie(live, "tok");
    expect(cookie).toMatch(/^__Host-sf_session=tok; /);
    for (const part of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=7776000"])
      expect(cookie.split("; ")).toContain(part);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("uses the plain name only over http on a local address", () => {
    expect(sessionCookieName(local)).toBe("sf_session");
    expect(sessionCookieName(new URL("http://demo.example.com/"))).toBe("__Host-sf_session");
    expect(sessionCookieName(new URL("https://localhost/"))).toBe("__Host-sf_session");
    expect(sessionCookie(local, "tok")).not.toContain("Secure");
  });

  it("clears with an empty value and Max-Age=0", () => {
    expect(sessionCookie(live, "")).toMatch(/^__Host-sf_session=; .*Max-Age=0$/);
  });

  it("reads only its own cookie", () => {
    const req = (url: string, cookie: string) => new Request(url, { headers: { cookie } });
    expect(sessionToken(req(live.href, "a=1; __Host-sf_session=tok; b=2"))).toBe("tok");
    // A deployed copy ignores the local name (a sibling subdomain could have set it).
    expect(sessionToken(req(live.href, "sf_session=evil"))).toBeNull();
    expect(sessionToken(req(live.href, "x__Host-sf_session=evil"))).toBeNull();
    expect(sessionToken(req(local.href, "sf_session=tok"))).toBe("tok");
    expect(sessionToken(new Request(live.href))).toBeNull();
  });
});
