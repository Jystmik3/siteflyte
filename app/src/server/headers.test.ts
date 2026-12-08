import { describe, expect, it } from "vitest";
import { withSecurityHeaders } from "./headers";

describe("withSecurityHeaders", () => {
  it("adds the headers and keeps the status, body and existing headers", async () => {
    const res = withSecurityHeaders(
      new Response("hi", { status: 206, headers: { "content-type": "text/plain", "x-frame-options": "SAMEORIGIN" } }),
    );
    expect(res.status).toBe(206);
    expect(await res.text()).toBe("hi");
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
    // One already set by a handler wins.
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });
});
