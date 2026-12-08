import { describe, expect, it } from "vitest";
import { converterReplyError } from "./converter";

describe("converterReplyError", () => {
  it("names a key mismatch on 401", () => {
    expect(converterReplyError(401)).toBe(
      "The converter refused the request: the CONVERTER_KEY set on the portal and on the converter don't match.",
    );
  });

  it("keeps the unreachable message for other replies", () => {
    for (const status of [400, 404, 500, 502, 503])
      expect(converterReplyError(status)).toBe(
        "The converter couldn't be reached. Retry in a few minutes.",
      );
  });
});

describe("converterBase", () => {
  it("takes an https address and drops a trailing slash", async () => {
    const { converterBase } = await import("./converter");
    expect(converterBase("https://converter.example.com/")).toBe("https://converter.example.com");
    expect(converterBase(" https://converter.example.com ")).toBe("https://converter.example.com");
  });
  it("is null when unset, not https, or not an address", async () => {
    const { converterBase } = await import("./converter");
    for (const v of [undefined, "", "  ", "http://converter.example.com", "converter", "javascript:alert(1)"])
      expect(converterBase(v)).toBeNull();
  });
});
