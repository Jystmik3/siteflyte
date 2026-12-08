import { describe, expect, it } from "vitest";
import { gate, isSafeNext } from "./gate";

const SITE = "https://demo.example.com";
const page = (path: string, method = "GET") => new Request(SITE + path, { method, headers: { accept: "text/html,*/*" } });
const user = { id: "u", email: "a@example.com", role: "staff" };

describe("the gate in front of the app's pages", () => {
  it("lets a signed-in person through", () => {
    for (const path of ["/", "/manage/demo", "/accounts", "/_serverFn/abc"]) expect(gate(page(path), user)).toBeNull();
  });

  it("signed out, only GET /sign-in passes", () => {
    expect(gate(page("/sign-in"), null)).toBeNull();
    expect(gate(page("/sign-in?next=/manage/demo"), null)).toBeNull();
    for (const path of ["/sign-in/", "/sign-in/x", "/SIGN-IN", "/sign-in%2f..", "/", "/accounts", "/guide", "/_serverFn/abc"])
      expect(gate(page(path), null)).not.toBeNull();
    expect(gate(page("/sign-in", "POST"), null)?.status).toBe(401);
  });

  it("sends signed-out page requests to the sign-in page, remembering where they were going", () => {
    const r = gate(page("/manage/demo?tab=1"), null)!;
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`${SITE}/sign-in?next=%2Fmanage%2Fdemo%3Ftab%3D1`);
    expect(gate(page("/"), null)!.headers.get("location")).toBe(`${SITE}/sign-in`);
  });

  it("refuses signed-out requests that are not page loads (server functions, data)", () => {
    const fn = new Request(`${SITE}/_serverFn/abc`, { method: "POST", headers: { accept: "application/json" } });
    expect(gate(fn, null)?.status).toBe(401);
    expect(gate(new Request(`${SITE}/_serverFn/abc`), null)?.status).toBe(401);
    expect(gate(page("/_serverFn/abc", "POST"), null)?.status).toBe(401);
  });

  it("sends a signed-in person away from the sign-in page", () => {
    const r = gate(page("/sign-in"), user)!;
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`${SITE}/`);
  });

  it("never redirects to another site after sign-in", () => {
    for (const ok of ["/", "/manage/demo", "/sites/demo?x=1"]) expect(isSafeNext(ok)).toBe(true);
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "", "/a b", "/a\n", `/${"a".repeat(400)}`])
      expect(isSafeNext(bad)).toBe(false);
    // The redirect target is always this copy's own sign-in page.
    const r = gate(page("//evil.example/x"), null)!;
    expect(new URL(r.headers.get("location")!).origin).toBe(SITE);
    expect(r.headers.get("location")).not.toContain("next=");
  });
});
