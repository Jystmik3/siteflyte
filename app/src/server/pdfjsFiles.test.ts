import { existsSync } from "node:fs";
import { version } from "pdfjs-dist/package.json";
import { describe, expect, it } from "vitest";
import { hasMissingImages, pdfjsUrls } from "@/client/lib/overlay";
import { pdfjsFiles } from "../../vite-pdfjs-files";

describe("pdf.js files", () => {
  it("serves the decoders, color profile and character maps where the app looks for them", () => {
    const files = pdfjsFiles();
    const urls = pdfjsUrls(version, "https://x.test");
    for (const url of [
      `${urls.wasmUrl}jbig2.wasm`,
      `${urls.wasmUrl}openjpeg.wasm`,
      `${urls.wasmUrl}qcms_bg.wasm`,
      `${urls.iccUrl}CGATS001Compat-v2-micro.icc`,
      `${urls.cMapUrl}UniJIS-UTF16-H.bcmap`,
    ]) {
      const file = files.get(new URL(url).pathname.slice(1));
      expect(file, url).toBeTruthy();
      expect(existsSync(file!)).toBe(true);
    }
    expect([...files.keys()].some((f) => f.includes("quickjs-eval"))).toBe(false);
  });
});

describe("images a PDF page lost", () => {
  const none = async () => new Set<unknown>();
  it("is false when every image was decoded", async () => {
    expect(await hasMissingImages([["a", {}]], [["f", {}]], none)).toBe(false);
  });
  it("sees one of the page's own images", async () => {
    expect(await hasMissingImages([["a", {}], ["b", null]], [], none)).toBe(true);
  });
  it("counts a shared image only on a page that draws it", async () => {
    expect(await hasMissingImages([], [["g", null]], none)).toBe(false);
    expect(await hasMissingImages([], [["g", null]], async () => new Set(["g"]))).toBe(true);
  });
});
