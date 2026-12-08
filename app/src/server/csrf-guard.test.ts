import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// TanStack Start protects server functions (sites, share links) from cross-site calls with
// its default CSRF middleware, but only while the app has no src/start.ts. An app-level
// requestMiddleware list replaces the default, so a start.ts must add createCsrfMiddleware itself.
describe("server-function CSRF guard", () => {
  it("stays on: no src/start.ts, or one that adds createCsrfMiddleware", () => {
    for (const f of ["src/start.ts", "src/start.tsx"]) {
      if (existsSync(f)) expect(readFileSync(f, "utf8")).toContain("createCsrfMiddleware");
    }
  });
});
