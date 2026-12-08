import { describe, expect, it } from "vitest";
import { fileCacheControl, flightVersion } from "./data";

describe("flight file caching", () => {
  it("versions a flight by publishedAt, else its packs", () => {
    expect(
      flightVersion({ publishedAt: "2026-11-18T02:00:00Z", packs: ["2d"] }),
    ).toBe("2026-11-18T02:00:00Z");
    expect(flightVersion({ packs: ["2dx", "3dx"] })).toBe("2dx.3dx");
    expect(flightVersion({ packs: [] })).toBeNull();
  });

  it("lets a browser keep a file asked for under the served version", () => {
    expect(fileCacheControl("v1", "v1")).toBe("private, max-age=86400");
    expect(fileCacheControl(null, "v1")).toBe("private, max-age=86400");
  });

  it("doesn't let a browser keep a file asked for under another version", () => {
    expect(fileCacheControl("v2", "v1")).toBe("no-store");
    expect(fileCacheControl("v2", null)).toBe("no-store");
  });
});
