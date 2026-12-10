import { describe, expect, it } from "vitest";
import { handleLogo, logoKey, logoType, matchesType, svgProblem } from "./logo";

const enc = (s: string) => new TextEncoder().encode(s);

// The shape of a real client logo as exported from a drawing program: an XML prolog, xmlns:xlink, plain shapes.
const FP = `<?xml version="1.0" encoding="UTF-8"?> <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="206px" height="61px" viewBox="0 0 206 61"><title>FP</title><g fill="none"><polygon fill="#009DA9" points="0 0 1 1"></polygon><path d="M1 1" fill="#FFFFFE"></path></g></svg>`;

describe("logo checks", () => {
  it("takes SVG, PNG, JPG and WebP only", () => {
    expect(logoType("image/svg+xml")).toBe("image/svg+xml");
    expect(logoType("image/PNG; charset=binary")).toBe("image/png");
    expect(logoType("image/gif")).toBeNull();
    expect(logoType("text/html")).toBeNull();
  });

  it("checks the bytes match the type", () => {
    expect(matchesType("image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true);
    expect(matchesType("image/png", new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false);
    expect(matchesType("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(matchesType("image/webp", enc("RIFF\0\0\0\0WEBPVP8 "))).toBe(true);
    expect(matchesType("image/svg+xml", enc(FP))).toBe(true);
    expect(matchesType("image/svg+xml", enc("<html><body>hi</body></html>"))).toBe(false);
  });

  it("accepts a plain SVG logo", () => {
    expect(svgProblem(FP)).toBeNull();
    expect(svgProblem(`<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/></svg>`)).toBeNull();
    expect(svgProblem(`<svg><image href="data:image/png;base64,AAAA"/></svg>`)).toBeNull();
    // What Illustrator, Inkscape and SVGO write: quoted url(), a plain DOCTYPE line.
    expect(svgProblem(`<svg><style>.a{fill:url("#g")}.b{fill:url('#g')}.c{fill:url( #g )}</style></svg>`)).toBeNull();
    expect(
      svgProblem(`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg/>`),
    ).toBeNull();
  });

  it("refuses SVGs that could run or load something", () => {
    for (const bad of [
      `<svg><script>alert(1)</script></svg>`,
      `<svg onload="alert(1)"></svg>`,
      `<svg><a href="javascript:alert(1)">x</a></svg>`,
      `<svg><foreignObject><div/></foreignObject></svg>`,
      `<svg><image href="https://example.com/track.png"/></svg>`,
      `<svg><use xlink:href="other.svg#a"/></svg>`,
      `<svg><rect style="fill:url(https://example.com/x)"/></svg>`,
      `<svg><style>@import url(x.css);</style></svg>`,
      `<!DOCTYPE svg [<!ENTITY x "y">]><svg>&x;</svg>`,
      `<svg><image href="data:image/svg+xml;base64,AAAA"/></svg>`,
      `<svg><s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script></svg>`,
      `<svg><a><set attributeName="href" to="https://example.com"/></a></svg>`,
      String.raw`<svg><style>@\69mport url(x.css);</style></svg>`,
      `<svg><image href=https://example.com/x.png /></svg>`,
      `<svg><rect style="fill:url( 'https://example.com/x' )"/></svg>`,
    ])
      expect(svgProblem(bad), bad).not.toBeNull();
  });
});

function fakeR2() {
  const store = new Map<string, { bytes: Uint8Array; type: string; uploaded: Date }>();
  return {
    store,
    files: {
      async get(k: string) {
        const o = store.get(k);
        return o
          ? { body: o.bytes, size: o.bytes.byteLength, httpMetadata: { contentType: o.type } }
          : null;
      },
      async head(k: string) {
        const o = store.get(k);
        return o
          ? { uploaded: o.uploaded, size: o.bytes.byteLength, httpMetadata: { contentType: o.type } }
          : null;
      },
      async put(k: string, bytes: Uint8Array, opts: { httpMetadata: { contentType: string } }) {
        store.set(k, { bytes, type: opts.httpMetadata.contentType, uploaded: new Date() });
      },
      async delete(k: string) {
        store.delete(k);
      },
    } as unknown as R2Bucket,
  };
}

const own = { origin: "https://portal.test", "sec-fetch-site": "same-origin" };
const put = (body: string | Uint8Array, type: string, headers: Record<string, string> = own) =>
  new Request("https://portal.test/data/demo/logo", {
    method: "PUT",
    headers: { "content-type": type, ...headers },
    body: body as BodyInit,
  });

describe("logo route", () => {
  it("lets a manager upload, everyone read, and a manager remove it", async () => {
    const r2 = fakeR2();
    const res = await handleLogo(put(FP, "image/svg+xml"), r2, { code: "demo", admin: true }, []);
    expect(res.status).toBe(200);
    expect(r2.store.has(logoKey("DEMO"))).toBe(true);

    const got = await handleLogo(new Request("https://portal.test/s/t/data/logo"), r2, { code: "demo", admin: false }, []);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/svg+xml");
    expect(got.headers.get("content-security-policy")).toContain("sandbox");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");

    const del = await handleLogo(
      new Request("https://portal.test/data/demo/logo", { method: "DELETE", headers: own }),
      r2,
      { code: "demo", admin: true },
      [],
    );
    expect(del.status).toBe(200);
    expect(r2.store.size).toBe(0);
  });

  it("refuses non-managers, other sites' pages, bad files and big files", async () => {
    const r2 = fakeR2();
    const as = (admin: boolean) => ({ code: "demo", admin });
    expect((await handleLogo(put(FP, "image/svg+xml"), r2, as(false), [])).status).toBe(403);
    expect(
      (await handleLogo(put(FP, "image/svg+xml", { origin: "https://evil.test" }), r2, as(true), [])).status,
    ).toBe(403);
    expect((await handleLogo(put("<svg onload=x>", "image/svg+xml"), r2, as(true), [])).status).toBe(400);
    expect((await handleLogo(put(FP, "image/png"), r2, as(true), [])).status).toBe(400);
    expect((await handleLogo(put(FP, "text/html"), r2, as(true), [])).status).toBe(415);
    const big = new Uint8Array(512 * 1024 + 1);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect((await handleLogo(put(big, "image/png"), r2, as(true), [])).status).toBe(413);
    expect(r2.store.size).toBe(0);
  });

  it("answers 404 with no logo, and HEAD without a body", async () => {
    const r2 = fakeR2();
    const as = { code: "demo", admin: false };
    expect((await handleLogo(new Request("https://portal.test/data/demo/logo"), r2, as, [])).status).toBe(404);
    expect((await handleLogo(new Request("https://portal.test/data/demo/logo/x"), r2, as, ["x"])).status).toBe(404);
    await handleLogo(put(FP, "image/svg+xml"), r2, { code: "demo", admin: true }, []);
    const head = await handleLogo(new Request("https://portal.test/data/demo/logo", { method: "HEAD" }), r2, as, []);
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(new TextEncoder().encode(FP).byteLength));
    expect(await head.text()).toBe("");
  });

  it("refuses an empty file, a write with no page headers and a delete by a non-manager", async () => {
    const r2 = fakeR2();
    const as = (admin: boolean) => ({ code: "demo", admin });
    expect((await handleLogo(put("", "image/svg+xml"), r2, as(true), [])).status).toBe(400);
    expect((await handleLogo(put(FP, "image/svg+xml", {}), r2, as(true), [])).status).toBe(403);
    await handleLogo(put(FP, "image/svg+xml"), r2, as(true), []);
    const del = new Request("https://portal.test/data/demo/logo", { method: "DELETE", headers: own });
    expect((await handleLogo(del, r2, as(false), [])).status).toBe(403);
    expect(r2.store.size).toBe(1);
    expect((await handleLogo(new Request("https://portal.test/data/demo/logo", { method: "POST", headers: own }), r2, as(true), [])).status).toBe(405);
  });
});
