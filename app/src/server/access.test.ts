import { describe, expect, it } from "vitest";
import { isOwner, markupBy } from "./access";

describe("isOwner", () => {
  it("is the owner role only", () => {
    expect(isOwner({ role: "owner" })).toBe(true);
    expect(isOwner({ role: "staff" })).toBe(false);
  });
});

describe("markupBy", () => {
  it("signs staff markups with the organization's name", () => {
    expect(markupBy("Sky Co")).toBe("Sky Co");
    expect(markupBy("  Sky Co ")).toBe("Sky Co");
  });
  it("falls back when no name is set", () => {
    expect(markupBy(undefined)).toBe("SiteFlyte");
    expect(markupBy(" ")).toBe("SiteFlyte");
  });
});
