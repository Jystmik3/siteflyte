import { describe, expect, it } from "vitest";
import { aciToHex, luminance, readableColor } from "./colors";

describe("drawing colors", () => {
  it("reads the AutoCAD color index", () => {
    expect(aciToHex(1)).toBe("#ff0000");
    expect(aciToHex(5)).toBe("#0000ff");
    expect(aciToHex(7)).toBe("#ffffff");
    expect(aciToHex(256)).toBe("#ffffff");
  });

  it("makes lines readable over a photo", () => {
    expect(readableColor("#000000")).toBe("#ffffff");
    expect(readableColor("#808080")).toBe("#ffffff");
    expect(readableColor("#ff0000")).toBe("#ff0000");
    const blue = readableColor("#0000ff");
    expect(blue).not.toBe("#ffffff");
    expect(luminance(blue)).toBeGreaterThanOrEqual(0.12);
  });
});
