// Files behind an address that browsers keep for a year must never change: once a photo,
// panorama, video or plan is ready, every write to its files is refused. And a video upload
// left open can be given up, so R2 does not hold its pieces for good.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleOverlays } from "./overlays";
import { handlePanoramas } from "./panoramas";
import { runSweep } from "./sweep";
import { flightsHarness } from "./testFlights";

const OWN = { origin: "https://portal.test", "sec-fetch-site": "same-origin" };
type Harness = Awaited<ReturnType<typeof flightsHarness>>;
let h: Harness;

/** One request to /data/demo/<panoramas|overlays>/<path>, as the Manage page sends it. */
function call(kind: "panoramas" | "overlays", method: string, path: string, body?: unknown, type = "image/jpeg") {
  const bytes = body instanceof Uint8Array;
  const [pathname] = path.split("?");
  const request = new Request(`https://portal.test/data/demo/${kind}/${path}`, {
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
  const access = { code: "demo", admin: true, by: "pilot@example.com" };
  const rest = pathname ? pathname.split("/") : [];
  return kind === "panoramas" ? handlePanoramas(request, h.env, access, rest) : handleOverlays(request, h.env, access, rest);
}

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const stored = (key: string) => [...h.r2.store.get(key)!.bytes];
const field = async (table: string, id: string, column: string) =>
  (await h.db.prepare(`SELECT ${column} AS v FROM ${table} WHERE id = ?`).bind(id).first<{ v: unknown }>())?.v;

async function newItem(kind: "photo" | "video") {
  const base = { flightDir: "20261117", lat: 40, lon: -100, width: 4000, height: 3000 };
  const track = { points: [[0, 40, -100, 10, 0, -10], [1, 40.001, -100, 10, 0, -10]] };
  const res = await call("panoramas", "POST", "", kind === "video" ? { ...base, kind, track } : { ...base, kind });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

beforeEach(async () => {
  h = await flightsHarness();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("a photo that is ready", () => {
  it("takes its files until it is ready, then refuses every write to them", async () => {
    const id = await newItem("photo");
    const key = (f: string) => `sites/demo/panos/${id}/${f}`;
    for (const f of ["thumb.jpg", "phone.jpg", "full.jpg", "original.jpg"])
      expect((await call("panoramas", "PUT", `${id}/${f}`, bytes(8, 1))).status).toBe(200);
    // Not ready yet: a file can still be sent again (a retry of a piece that failed).
    expect((await call("panoramas", "PUT", `${id}/thumb.jpg`, bytes(8, 2))).status).toBe(200);
    expect(stored(key("thumb.jpg"))).toEqual([...bytes(8, 2)]);
    expect((await call("panoramas", "POST", `${id}/ready`)).status).toBe(200);

    for (const f of ["thumb.jpg", "phone.jpg", "full.jpg", "original.jpg"]) {
      const res = await call("panoramas", "PUT", `${id}/${f}`, bytes(8, 9));
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("already published");
    }
    expect(stored(key("thumb.jpg"))).toEqual([...bytes(8, 2)]);
    expect(stored(key("full.jpg"))).toEqual([...bytes(8, 1)]);
    // Its name can still change, and marking it ready again is harmless.
    expect((await call("panoramas", "PATCH", id, { name: "North gate" })).status).toBe(200);
    expect((await call("panoramas", "POST", `${id}/ready`)).status).toBe(200);
  });
});

describe("a video", () => {
  const start = async (id: string) => {
    const res = await call("panoramas", "POST", `${id}/video.mp4?uploads`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { uploadId: string }).uploadId;
  };
  const piece = (id: string, uploadId: string, n: number, fill: number) =>
    call("panoramas", "PUT", `${id}/video.mp4?uploadId=${uploadId}&part=${n}`, bytes(6, fill), "application/octet-stream");
  const finish = (id: string, uploadId: string, parts: unknown[]) =>
    call("panoramas", "POST", `${id}/video.mp4?uploadId=${uploadId}`, { parts });

  it("keeps the upload's id on the row while it is under way and clears it when it finishes", async () => {
    const id = await newItem("video");
    const uploadId = await start(id);
    expect(await field("panoramas", id, "upload_id")).toBe(uploadId);
    const part = (await (await piece(id, uploadId, 1, 3)).json()) as { partNumber: number; etag: string };
    expect((await finish(id, uploadId, [part])).status).toBe(200);
    expect(await field("panoramas", id, "upload_id")).toBeNull();
    expect(stored(`sites/demo/panos/${id}/video.mp4`)).toEqual([...bytes(6, 3)]);
  });

  it("refuses to start, add to or finish an upload once it is ready", async () => {
    const id = await newItem("video");
    const uploadId = await start(id);
    const part = (await (await piece(id, uploadId, 1, 3)).json()) as { partNumber: number; etag: string };
    await finish(id, uploadId, [part]);
    await call("panoramas", "PUT", `${id}/thumb.jpg`, bytes(4, 1));
    expect((await call("panoramas", "POST", `${id}/ready`)).status).toBe(200);

    expect((await call("panoramas", "POST", `${id}/video.mp4?uploads`)).status).toBe(409);
    expect((await piece(id, uploadId, 1, 9)).status).toBe(409);
    expect((await finish(id, uploadId, [part])).status).toBe(409);
    expect((await call("panoramas", "PUT", `${id}/thumb.jpg`, bytes(4, 9))).status).toBe(409);
    expect(h.r2.uploads.size).toBe(0);
    expect(stored(`sites/demo/panos/${id}/video.mp4`)).toEqual([...bytes(6, 3)]);
  });

  it("closes an upload that was still open when the video is marked ready", async () => {
    const id = await newItem("video");
    const first = await start(id);
    const part = (await (await piece(id, first, 1, 3)).json()) as { partNumber: number; etag: string };
    await finish(id, first, [part]);
    // A second upload opened before "ready" could otherwise replace the file afterward.
    const second = await start(id);
    await piece(id, second, 1, 9);
    await call("panoramas", "PUT", `${id}/thumb.jpg`, bytes(4, 1));
    expect((await call("panoramas", "POST", `${id}/ready`)).status).toBe(200);
    expect(h.r2.uploads.size).toBe(0);
    expect(await field("panoramas", id, "upload_id")).toBeNull();
    expect(stored(`sites/demo/panos/${id}/video.mp4`)).toEqual([...bytes(6, 3)]);
  });

  it("takes only the upload on the row: starting again aborts the one before", async () => {
    const id = await newItem("video");
    const first = await start(id);
    await piece(id, first, 1, 3);
    const second = await start(id);
    expect([...h.r2.uploads.keys()]).toEqual([second]);
    const res = await piece(id, first, 2, 3);
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("Upload the video again");
    expect((await piece(id, second, 1, 4)).status).toBe(200);
  });

  it("gives up an unfinished upload on request, and when the item is deleted", async () => {
    const id = await newItem("video");
    const uploadId = await start(id);
    await piece(id, uploadId, 1, 3);
    const res = await call("panoramas", "DELETE", `${id}/video.mp4`);
    expect(await res.json()).toEqual({ ok: true, aborted: true });
    expect(h.r2.uploads.size).toBe(0);
    expect(await field("panoramas", id, "upload_id")).toBeNull();
    expect((await piece(id, uploadId, 2, 3)).status).toBe(409);
    // Nothing open: asking again is harmless.
    expect(await (await call("panoramas", "DELETE", `${id}/video.mp4`)).json()).toEqual({ ok: true, aborted: false });

    // The page deletes the whole item when an upload fails: its open upload goes with it.
    await start(id);
    expect(h.r2.uploads.size).toBe(1);
    expect((await call("panoramas", "DELETE", id)).status).toBe(200);
    expect(h.r2.uploads.size).toBe(0);
    expect(await field("panoramas", id, "id")).toBeUndefined();
  });

  it("the daily sweep aborts the upload of a video that never finished", async () => {
    const id = await newItem("video");
    await start(id);
    const fresh = await newItem("video");
    await start(fresh);
    await h.db.prepare(`UPDATE panoramas SET created_at = datetime('now', '-8 days') WHERE id = ?`).bind(id).run();
    const summary = await runSweep(h.env);
    expect(summary.media).toEqual({ panoramas: 1, overlays: 0, uploadsAborted: 1 });
    expect(await field("panoramas", id, "id")).toBeUndefined();
    // The one started today is left alone, with its upload.
    expect([...h.r2.uploads.values()].map((u) => u.key)).toEqual([`sites/demo/panos/${fresh}/video.mp4`]);
    expect((await runSweep(h.env)).media).toEqual({ panoramas: 0, overlays: 0, uploadsAborted: 0 });
  });
});

describe("a plan that is ready", () => {
  it("takes its files until it is ready, then refuses every write to them", async () => {
    const pyramid = { tile: 512, format: "webp", levels: [{ w: 400, h: 300, cols: 1, rows: 1 }], tiles: [[0, 10]] };
    const made = await call("overlays", "POST", "", { name: "Grading", width: 400, height: 300, tiles: pyramid });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const key = (f: string) => `sites/demo/overlays/${id}/${f}`;
    expect((await call("overlays", "PUT", `${id}/tiles.bin`, bytes(10, 1), "application/octet-stream")).status).toBe(200);
    expect((await call("overlays", "PUT", `${id}/original`, bytes(5, 1), "application/pdf")).status).toBe(200);
    expect((await call("overlays", "PUT", `${id}/original`, bytes(5, 2), "application/pdf")).status).toBe(200);
    expect((await call("overlays", "POST", `${id}/ready`)).status).toBe(200);

    const tiles = await call("overlays", "PUT", `${id}/tiles.bin`, bytes(10, 9), "application/octet-stream");
    expect(tiles.status).toBe(409);
    expect(await tiles.text()).toContain("already published");
    expect((await call("overlays", "PUT", `${id}/original`, bytes(5, 9), "application/pdf")).status).toBe(409);
    expect(stored(key("tiles.bin"))).toEqual([...bytes(10, 1)]);
    expect(stored(key("original"))).toEqual([...bytes(5, 2)]);
    // Placing and renaming it still work.
    expect((await call("overlays", "PATCH", id, { name: "Grading rev B" })).status).toBe(200);
  });
});
