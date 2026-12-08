import { describe, expect, it } from "vitest";
import { devUser, isLocalHost, wasForwarded } from "./session";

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
