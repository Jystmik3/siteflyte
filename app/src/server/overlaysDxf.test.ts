// DXF plans (WET-75): their files, their placement, and who sees them.
import { beforeEach, describe, expect, it } from "vitest";
import { handleOverlays, NO_SYSTEM_MESSAGE, originalExt, parseNewDrawing, parsePlacement } from "./overlays";
import { flightsHarness } from "./testFlights";

const OWN = { origin: "https://portal.test", "sec-fetch-site": "same-origin" };
type Harness = Awaited<ReturnType<typeof flightsHarness>>;
let h: Harness;

function call(method: string, path: string, body?: unknown, type = "application/json", admin = true) {
  const bytes = body instanceof Uint8Array;
  const request = new Request(`https://portal.test/data/demo/overlays/${path}`, {
    method,
    headers: {
      ...OWN,
      ...(body === undefined
        ? {}
        : bytes
          ? { "content-type": type, "content-length": String(body.byteLength) }
          : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : bytes ? (body as BodyInit) : JSON.stringify(body),
  });
  return handleOverlays(request, h.env, { code: "demo", admin, by: "pilot@example.com" }, path ? path.split("/") : []);
}

const DRAWING = {
  bbox: [5000, 5000, 5400, 5300],
  layers: [{ name: "C-SITE", color: "#ff0000", on: true, count: 12 }],
  notes: ["Left out: 1 table."],
};
const PLACED = { a: 0.9997, b: 0.001, tx: 3_176_000, ty: 1_607_000, source: "site" };
const bytes = (n: number) => new Uint8Array(n).fill(7);

async function newDrawing(extra: Record<string, unknown> = {}) {
  const res = await call("POST", "", { kind: "dxf", name: "Site plan", drawing: DRAWING, transform: PLACED, checkNeeded: false, ...extra });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function readyDrawing(extra: Record<string, unknown> = {}) {
  const id = await newDrawing(extra);
  expect((await call("PUT", `${id}/linework`, bytes(40), "application/gzip")).status).toBe(200);
  expect((await call("PUT", `${id}/original`, bytes(80), "application/dxf")).status).toBe(200);
  expect((await call("POST", `${id}/ready`)).status).toBe(200);
  return id;
}

const list = async (admin: boolean) =>
  ((await (await call("GET", "", undefined, "", admin)).json()) as { overlays: { id: string }[] }).overlays.map((o) => o.id);

beforeEach(async () => {
  h = await flightsHarness();
  await h.db.prepare(`UPDATE sites SET crs_proj4 = '+proj=lcc +units=us-ft', crs_unit = 'ftUS' WHERE code = 'DEMO'`).run();
});

describe("a new DXF plan", () => {
  it("takes a valid layer list and placement, and refuses a broken one", () => {
    expect(parseNewDrawing({ kind: "dxf", name: "x", drawing: DRAWING, transform: PLACED })).toMatchObject({ kind: "dxf", width: 0, tiles: "{}" });
    expect(parseNewDrawing({ kind: "dxf", drawing: DRAWING, transform: null })).toMatchObject({ transform: null, checkNeeded: false });
    const tooMany = { ...DRAWING, layers: Array.from({ length: 2001 }, (_, i) => ({ ...DRAWING.layers[0], name: `L${i}` })) };
    expect(parseNewDrawing({ kind: "dxf", drawing: tooMany })).toBeNull();
    expect(parseNewDrawing({ kind: "dxf", drawing: { ...DRAWING, bbox: [0, 0, NaN, 1] } })).toBeNull();
    expect(parseNewDrawing({ kind: "dxf", drawing: { ...DRAWING, notes: Array(21).fill("x") } })).toBeNull();
    expect(parseNewDrawing({ kind: "dxf", drawing: DRAWING, transform: { ...PLACED, a: NaN } })).toBeNull();
    expect(parsePlacement({ ...PLACED, a: 5000, b: 0 })).toBeNull();
    expect(parsePlacement({ ...PLACED, source: "guess" })).toBeNull();
  });

  it("keeps a DXF as the original", () => {
    expect(originalExt("application/dxf")).toBe("dxf");
  });

  it("is refused on a site with no coordinate system yet", async () => {
    await h.db.prepare(`UPDATE sites SET crs_proj4 = NULL WHERE code = 'DEMO'`).run();
    const res = await call("POST", "", { kind: "dxf", drawing: DRAWING, transform: null });
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(NO_SYSTEM_MESSAGE);
  });
});

describe("a DXF plan's files", () => {
  it("takes linework and a DXF, not tiles; an image plan takes neither", async () => {
    const id = await newDrawing();
    expect((await call("PUT", `${id}/tiles.bin`, bytes(8), "application/octet-stream")).status).toBe(404);
    expect((await call("PUT", `${id}/original`, bytes(8), "application/pdf")).status).toBe(415);
    const ready = await call("POST", `${id}/ready`);
    expect(ready.status).toBe(409);
    expect(await ready.text()).toBe("Missing files: linework, original");

    const levels = [{ w: 10, h: 10, cols: 1, rows: 1 }];
    const image = await call("POST", "", { name: "C1", width: 10, height: 10, tiles: { tile: 512, format: "webp", levels, tiles: [[0, 8]] } });
    const imageId = ((await image.json()) as { id: string }).id;
    expect((await call("PUT", `${imageId}/linework`, bytes(8), "application/gzip")).status).toBe(404);
    expect((await call("PUT", `${imageId}/original`, bytes(8), "application/dxf")).status).toBe(415);
  });

  it("serves the linework to be kept, and the original under a .dxf name", async () => {
    const id = await readyDrawing();
    const res = await call("GET", `${id}/linework`, undefined, "", false);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("cache-control")).toContain("immutable");
    const original = await call("GET", `${id}/original`);
    expect(original.headers.get("content-disposition")).toBe(`attachment; filename="plan-${id.slice(0, 8)}.dxf"`);
    // Once ready, its files are final.
    expect((await call("PUT", `${id}/linework`, bytes(40), "application/gzip")).status).toBe(409);
  });

  it("removes its files when an upload that never finished is deleted", async () => {
    const id = await newDrawing();
    await call("PUT", `${id}/linework`, bytes(40), "application/gzip");
    expect((await call("DELETE", id)).status).toBe(200);
    expect(h.r2.store.has(`sites/demo/overlays/${id}/linework`)).toBe(false);
  });
});

describe("who sees a DXF plan", () => {
  it("hides one waiting for a check from everyone but admins", async () => {
    const checked = await readyDrawing();
    const waiting = await readyDrawing({ checkNeeded: true });
    const unplaced = await readyDrawing({ transform: null });
    expect(await list(true)).toEqual([checked, waiting, unplaced]);
    expect(await list(false)).toEqual([checked]);
    expect((await call("GET", `${waiting}/linework`, undefined, "", false)).status).toBe(404);
  });

  it("lists one with its layers and placement, and no tiles", async () => {
    const id = await readyDrawing();
    const { overlays } = (await (await call("GET", "")).json()) as { overlays: Record<string, unknown>[] };
    expect(overlays.find((o) => o.id === id)).toMatchObject({
      kind: "dxf",
      tiles: null,
      drawing: DRAWING,
      transform: PLACED,
      checkNeeded: false,
      opacity: 100,
    });
  });

  it("is marked checked only once it has a placement", async () => {
    const unplaced = await readyDrawing({ transform: null });
    expect((await call("PATCH", unplaced, { checkNeeded: false })).status).toBe(400);
    const eye = { a: 1, b: 0, tx: 10, ty: 20, source: "eye" };
    const res = await call("PATCH", unplaced, { transform: eye, checkNeeded: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ transform: eye, checkNeeded: false });
    expect(await list(false)).toEqual([unplaced]);
    expect((await call("PATCH", unplaced, { checkNeeded: true })).status).toBe(400);
  });
});
