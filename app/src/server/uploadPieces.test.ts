// The tile packs of plans and panoramas can go up in pieces, so that a dropped connection costs
// one piece and not the whole pack, and a pack over Cloudflare's 100 MB a request still goes up.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleOverlays } from "./overlays";
import { handlePanoramas } from "./panoramas";
import { removeSite } from "./siteRemove";
import { runSweep } from "./sweep";
import { flightsHarness } from "./testFlights";
import { PIECE_BYTES } from "./uploadPieces";

const REST = 10; // bytes in the last piece
const TOTAL = PIECE_BYTES + REST;
const access = { code: "demo", admin: true, by: "pilot@example.com" };
let h: Awaited<ReturnType<typeof flightsHarness>>;

type Kind = "overlays" | "panoramas";
function call(kind: Kind, method: string, path: string, body?: unknown, admin = true) {
  const raw = body instanceof Uint8Array;
  const request = new Request(`https://portal.test/data/demo/${kind}/${path}`, {
    method,
    headers: {
      origin: "https://portal.test",
      "sec-fetch-site": "same-origin",
      ...(raw
        ? { "content-type": "application/octet-stream", "content-length": String(body.byteLength) }
        : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
  });
  const rest = path.split("?")[0].split("/").filter(Boolean);
  const who = { ...access, admin };
  return kind === "overlays" ? handleOverlays(request, h.env, who, rest) : handlePanoramas(request, h.env, who, rest);
}

async function newItem(kind: Kind) {
  const body =
    kind === "overlays"
      ? {
          name: "Grading",
          width: 400,
          height: 300,
          tiles: { tile: 512, format: "webp", levels: [{ w: 400, h: 300, cols: 1, rows: 1 }], tiles: [[0, TOTAL]] },
        }
      : {
          flightDir: "20261117",
          lat: 40,
          lon: -100,
          width: 4000,
          height: 2000,
          tiles: { cols: 2, rows: 1, tiles: [[0, PIECE_BYTES], [PIECE_BYTES, REST]] },
        };
  const res = await call(kind, "POST", "", body);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
type Part = { partNumber: number; etag: string };
async function start(kind: Kind, id: string) {
  const res = await call(kind, "POST", `${id}/tiles.bin?uploads`);
  expect(res.status).toBe(200);
  return (await res.json()) as { uploadId: string; pieceBytes: number };
}
const piece = (kind: Kind, id: string, uploadId: string, n: number, body: Uint8Array) =>
  call(kind, "PUT", `${id}/tiles.bin?uploadId=${uploadId}&part=${n}`, body);
const finish = (kind: Kind, id: string, uploadId: string, parts: Part[]) =>
  call(kind, "POST", `${id}/tiles.bin?uploadId=${uploadId}`, { parts });
const openId = async (kind: Kind, id: string) =>
  (await h.db.prepare(`SELECT upload_id AS v FROM ${kind} WHERE id = ?`).bind(id).first<{ v: string | null }>())?.v;
const keyOf = (kind: Kind, id: string) => `sites/demo/${kind === "overlays" ? "overlays" : "panos"}/${id}/tiles.bin`;

async function bothPieces(kind: Kind, id: string, uploadId: string) {
  const parts: Part[] = [];
  for (const [n, body] of [[1, bytes(PIECE_BYTES, 1)], [2, bytes(REST, 2)]] as const) {
    const res = await piece(kind, id, uploadId, n, body);
    expect(res.status).toBe(200);
    parts.push((await res.json()) as Part);
  }
  return parts;
}

beforeEach(async () => {
  h = await flightsHarness();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe.each(["overlays", "panoramas"] as const)("a tile pack in pieces (%s)", (kind) => {
  it("is put together in order, and the upload is closed", async () => {
    const id = await newItem(kind);
    const { uploadId, pieceBytes } = await start(kind, id);
    expect(pieceBytes).toBe(PIECE_BYTES);
    expect(await openId(kind, id)).toBe(uploadId);
    const parts = await bothPieces(kind, id, uploadId);
    expect((await finish(kind, id, uploadId, parts)).status).toBe(200);
    const pack = h.r2.store.get(keyOf(kind, id))!.bytes;
    expect(pack.byteLength).toBe(TOTAL);
    expect([pack[0], pack[PIECE_BYTES - 1], pack[PIECE_BYTES], pack[TOTAL - 1]]).toEqual([1, 1, 2, 2]);
    expect(await openId(kind, id)).toBeNull();
    expect(h.r2.uploads.size).toBe(0);
  });

  it("says yes again when the answer to finishing was lost, but not after it was given up", async () => {
    const id = await newItem(kind);
    const { uploadId } = await start(kind, id);
    const parts = await bothPieces(kind, id, uploadId);
    expect((await finish(kind, id, uploadId, parts)).status).toBe(200);
    expect((await finish(kind, id, uploadId, parts)).status).toBe(200);
    expect(h.r2.store.get(keyOf(kind, id))!.bytes.byteLength).toBe(TOTAL);

    const other = await newItem(kind);
    const open = await start(kind, other);
    expect((await call(kind, "DELETE", `${other}/tiles.bin`)).status).toBe(200);
    expect((await finish(kind, other, open.uploadId, parts)).status).toBe(409);
  });

  it("takes a piece again after one was lost", async () => {
    const id = await newItem(kind);
    const { uploadId } = await start(kind, id);
    expect((await piece(kind, id, uploadId, 1, bytes(PIECE_BYTES, 9))).status).toBe(200);
    const parts = await bothPieces(kind, id, uploadId);
    expect((await finish(kind, id, uploadId, parts)).status).toBe(200);
    expect(h.r2.store.get(keyOf(kind, id))!.bytes[0]).toBe(1);
  });

  it("refuses a piece that isn't the size the index calls for, or past the end", async () => {
    const id = await newItem(kind);
    const { uploadId } = await start(kind, id);
    expect((await piece(kind, id, uploadId, 1, bytes(REST, 1))).status).toBe(400);
    expect((await piece(kind, id, uploadId, 2, bytes(REST + 1, 1))).status).toBe(400);
    expect((await piece(kind, id, uploadId, 3, bytes(REST, 1))).status).toBe(400);
    expect((await piece(kind, id, uploadId, 0, bytes(REST, 1))).status).toBe(400);
  });

  it("keeps nothing when a piece is missing at the end", async () => {
    const id = await newItem(kind);
    const { uploadId } = await start(kind, id);
    const [first] = await bothPieces(kind, id, uploadId);
    expect((await finish(kind, id, uploadId, [first])).status).toBe(400);
    expect(h.r2.store.has(keyOf(kind, id))).toBe(false);
  });

  it("refuses every step once the item is ready, and closes an upload left open", async () => {
    const id = await newItem(kind);
    const { uploadId } = await start(kind, id);
    const parts = await bothPieces(kind, id, uploadId);
    await finish(kind, id, uploadId, parts);
    const second = await start(kind, id);
    for (const f of kind === "overlays" ? ["original"] : ["thumb.jpg", "phone.jpg", "original.jpg"])
      h.r2.seed(keyOf(kind, id).replace("tiles.bin", f), "x");
    expect((await call(kind, "POST", `${id}/ready`)).status).toBe(200);
    expect(h.r2.uploads.size).toBe(0);
    expect(await openId(kind, id)).toBeNull();
    expect((await call(kind, "POST", `${id}/tiles.bin?uploads`)).status).toBe(409);
    expect((await piece(kind, id, second.uploadId, 1, bytes(PIECE_BYTES, 9))).status).toBe(409);
    expect((await finish(kind, id, second.uploadId, parts)).status).toBe(409);
  });

  it("is for staff only", async () => {
    const id = await newItem(kind);
    expect((await call(kind, "POST", `${id}/tiles.bin?uploads`, undefined, false)).status).toBe(403);
  });

  it("leaves no open upload behind: deleted, started again, swept, or with its site", async () => {
    const deleted = await newItem(kind);
    await start(kind, deleted);
    expect((await call(kind, "DELETE", deleted)).status).toBe(200);
    expect(h.r2.uploads.size).toBe(0);

    const again = await newItem(kind);
    const first = await start(kind, again);
    const second = await start(kind, again);
    expect([...h.r2.uploads.keys()]).toEqual([second.uploadId]);
    expect((await piece(kind, again, first.uploadId, 2, bytes(REST, 1))).status).toBe(409);

    await h.db.prepare(`UPDATE ${kind} SET created_at = datetime('now', '-8 days') WHERE id = ?`).bind(again).run();
    expect((await runSweep(h.env)).media).toMatchObject({ [kind]: 1, uploadsAborted: 1 });
    expect(h.r2.uploads.size).toBe(0);

    await start(kind, await newItem(kind));
    await removeSite(h.env, "demo", "owner@example.com");
    expect(h.r2.uploads.size).toBe(0);
  });
});
