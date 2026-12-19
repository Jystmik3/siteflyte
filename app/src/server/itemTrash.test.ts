// Deleting a photo, video, plan or markup hides it everywhere and keeps it for 30 days, so an
// owner can restore it; after that the daily sweep removes it for good.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listDeletedItems, purgeDeletedItems, purgeItem, restoreItem } from "./itemTrash";
import { handleMarkups, type MarkupAccess } from "./markups";
import { handleOverlays } from "./overlays";
import { handlePanoramas } from "./panoramas";
import { setSiteClosed } from "./siteClosed";
import { runSweep } from "./sweep";
import { flightsHarness } from "./testFlights";

const OWN = { origin: "https://portal.test", "sec-fetch-site": "same-origin" };
type Harness = Awaited<ReturnType<typeof flightsHarness>>;
let h: Harness;

const STAFF = { code: "demo", admin: true, by: "pilot@example.com" };
const LINK = { code: "demo", admin: false, by: "GC superintendent" };
const STAFF_MARKUPS: MarkupAccess = { code: "demo", canEdit: true, by: "pilot@example.com", owner: "u:1", manage: true };
const EDIT_LINK: MarkupAccess = { code: "demo", canEdit: true, by: "GC superintendent", owner: "s:link1", manage: false };
const VIEW_LINK: MarkupAccess = { code: "demo", canEdit: false, by: "Subs", owner: "s:link2", manage: false };

function request(kind: string, method: string, path: string, body?: unknown, type = "image/jpeg") {
  const bytes = body instanceof Uint8Array;
  return new Request(`https://portal.test/data/demo/${kind}/${path}`, {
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
}
const rest = (path: string) => (path ? path.split("/") : []);
const media = (method: string, path: string, body?: unknown, access = STAFF) =>
  handlePanoramas(request("panoramas", method, path, body), h.env, access, rest(path));
const plans = (method: string, path: string, body?: unknown, access = STAFF, type = "application/octet-stream") =>
  handleOverlays(request("overlays", method, path, body, type), h.env, access, rest(path));
const markups = (method: string, path: string, body?: unknown, access = STAFF_MARKUPS) =>
  handleMarkups(request("markups", method, path, body), h.env, access, rest(path));

const bytes = (n: number) => new Uint8Array(n).fill(1);
const sql = (q: string, ...args: (string | number | null)[]) => h.db.prepare(q).bind(...args).run();
const waiting = async () =>
  (await h.db.prepare(`SELECT prefix FROM file_removals ORDER BY prefix`).all<{ prefix: string }>()).results.map((r) => r.prefix);
const ids = async (res: Response | Promise<Response>, key: string) =>
  ((await (await res).json()) as Record<string, { id: string }[]>)[key].map((r) => r.id);

async function photo(ready = true) {
  const made = await media("POST", "", { kind: "photo", flightDir: "20261117", lat: 40, lon: -100, width: 4000, height: 3000, name: "North gate" });
  const { id } = (await made.json()) as { id: string };
  for (const f of ["thumb.jpg", "phone.jpg", "full.jpg", "original.jpg"]) await media("PUT", `${id}/${f}`, bytes(8));
  if (ready) expect((await media("POST", `${id}/ready`)).status).toBe(200);
  return id;
}

async function plan(ready = true) {
  const pyramid = { tile: 512, format: "webp", levels: [{ w: 400, h: 300, cols: 1, rows: 1 }], tiles: [[0, 10]] };
  const made = await plans("POST", "", { name: "Grading", width: 400, height: 300, tiles: pyramid });
  const { id } = (await made.json()) as { id: string };
  await plans("PUT", `${id}/tiles.bin`, bytes(10));
  await plans("PUT", `${id}/original`, bytes(5), STAFF, "application/pdf");
  if (ready) {
    expect((await plans("POST", `${id}/ready`)).status).toBe(200);
    expect((await plans("PATCH", id, { transform: { lon: -100, lat: 40, mpp: 0.1, rotation: 0 } })).status).toBe(200);
  }
  return id;
}

async function markup(access = STAFF_MARKUPS, name = "") {
  const made = await markups(
    "POST",
    "",
    { kind: "Distance", label: "120 ft", detail: "", name, geometry: { type: "LineString", coordinates: [[-100, 40], [-100.001, 40]] } },
    access,
  );
  expect(made.status).toBe(201);
  return (await made.json()) as { id: string; n: number };
}

beforeEach(async () => {
  h = await flightsHarness();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("deleting a photo", () => {
  it("hides it from staff, share links and its own files, and keeps the files", async () => {
    const id = await photo();
    const keep = await photo();
    expect((await media("DELETE", id)).status).toBe(200);

    expect(await ids(media("GET", ""), "panoramas")).toEqual([keep]);
    expect(await ids(media("GET", "", undefined, LINK), "panoramas")).toEqual([keep]);
    for (const access of [STAFF, LINK]) {
      expect((await media("GET", `${id}/phone.jpg`, undefined, access)).status).toBe(404);
      expect((await media("GET", `${id}/thumb.jpg`, undefined, access)).status).toBe(404);
    }
    expect((await media("GET", `${id}/original.jpg`)).status).toBe(404);
    expect((await media("PATCH", id, { name: "x" })).status).toBe(404);
    expect((await media("DELETE", id)).status).toBe(404);
    // Nothing left the bucket.
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toHaveLength(4);
    expect(await listDeletedItems(h.db, "demo")).toMatchObject([
      { source: "media", id, what: "Photo", name: "North gate", deletedBy: "pilot@example.com", daysLeft: 30 },
    ]);
  });

  it("comes back as it was when restored", async () => {
    const id = await photo();
    await media("DELETE", id);
    await restoreItem(h.db, "media", "demo", id);
    expect(await ids(media("GET", "", undefined, LINK), "panoramas")).toEqual([id]);
    expect((await media("GET", `${id}/phone.jpg`, undefined, LINK)).status).toBe(200);
    expect(await listDeletedItems(h.db, "demo")).toEqual([]);
    await expect(restoreItem(h.db, "media", "demo", id)).rejects.toThrow("no longer in Recently deleted");
  });

  it("removes an upload that never finished at once, as before", async () => {
    const id = await photo(false);
    expect((await media("DELETE", id)).status).toBe(200);
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toEqual([]);
    expect(await listDeletedItems(h.db, "demo")).toEqual([]);
    expect((await h.db.prepare(`SELECT count(*) AS n FROM panoramas`).first<{ n: number }>())?.n).toBe(0);
  });

  it("can't be restored on a closed site, or into another site", async () => {
    const id = await photo();
    await media("DELETE", id);
    await expect(restoreItem(h.db, "media", "nope", id)).rejects.toThrow("no longer in Recently deleted");
    await setSiteClosed(h.db, "demo", true);
    await expect(restoreItem(h.db, "media", "demo", id)).rejects.toThrow("This site is closed");
    await setSiteClosed(h.db, "demo", false);
    await restoreItem(h.db, "media", "demo", id);
    expect(await ids(media("GET", ""), "panoramas")).toEqual([id]);
  });

  it("does not count toward the site's limit while deleted, and can't be restored past it", async () => {
    const id = await photo();
    await media("DELETE", id);
    const filler = `INSERT INTO panoramas (id, site_code, flight_dir, lat, lon, width, height, ready, created_by)
      SELECT 'f' || value, 'DEMO', '20261117', 1, 1, 10, 5, 1, 't' FROM json_each(?)`;
    await sql(filler, JSON.stringify(Array.from({ length: 999 }, (_, i) => i)));
    // 999 live: one more fits, though 1000 rows exist.
    const extra = await photo();
    await expect(restoreItem(h.db, "media", "demo", id)).rejects.toThrow("already holds 1000");
    await media("DELETE", extra);
    await restoreItem(h.db, "media", "demo", id);
  });
});

describe("deleting a plan", () => {
  it("hides it and its tiles from everyone until it is restored", async () => {
    const id = await plan();
    expect(await ids(plans("GET", "", undefined, LINK), "overlays")).toEqual([id]);
    expect((await plans("DELETE", id)).status).toBe(200);
    expect(await ids(plans("GET", ""), "overlays")).toEqual([]);
    expect(await ids(plans("GET", "", undefined, LINK), "overlays")).toEqual([]);
    expect((await plans("GET", `${id}/tiles/0_0_0`, undefined, LINK)).status).toBe(404);
    expect((await plans("GET", `${id}/original`)).status).toBe(404);
    expect(h.r2.keys(`sites/demo/overlays/${id}/`)).toHaveLength(2);
    expect(await listDeletedItems(h.db, "demo")).toMatchObject([{ source: "plan", id, what: "Plan", name: "Grading" }]);

    await restoreItem(h.db, "plan", "demo", id);
    expect(await ids(plans("GET", "", undefined, LINK), "overlays")).toEqual([id]);
    expect((await plans("GET", `${id}/tiles/0_0_0`, undefined, LINK)).status).toBe(200);
  });

  it("removes one whose upload never finished at once", async () => {
    const id = await plan(false);
    await plans("DELETE", id);
    expect(h.r2.keys(`sites/demo/overlays/${id}/`)).toEqual([]);
    expect(await listDeletedItems(h.db, "demo")).toEqual([]);
  });
});

describe("deleting a markup", () => {
  it("hides it from everyone; an owner can restore one deleted through a share link", async () => {
    const mine = await markup(EDIT_LINK, "Stockpile edge");
    const other = await markup();
    expect((await markups("DELETE", mine.id, undefined, EDIT_LINK)).status).toBe(200);
    for (const access of [STAFF_MARKUPS, EDIT_LINK, VIEW_LINK])
      expect(await ids(markups("GET", "", undefined, access), "markups")).toEqual([other.id]);
    expect((await markups("PATCH", mine.id, { name: "x" })).status).toBe(404);
    // Deleting it again is still fine (another tab), and adds nothing.
    expect((await markups("DELETE", mine.id, undefined, EDIT_LINK)).status).toBe(200);
    expect(await listDeletedItems(h.db, "demo")).toMatchObject([
      { source: "markup", id: mine.id, what: "Markup 1 (Distance)", name: "Stockpile edge", deletedBy: "GC superintendent" },
    ]);

    await restoreItem(h.db, "markup", "demo", mine.id);
    expect(await ids(markups("GET", "", undefined, VIEW_LINK), "markups")).toEqual([mine.id, other.id]);
  });

  it("still refuses a link that may not change it", async () => {
    const staffs = await markup();
    expect((await markups("DELETE", staffs.id, undefined, EDIT_LINK)).status).toBe(403);
    expect((await markups("DELETE", staffs.id, undefined, VIEW_LINK)).status).toBe(403);
    expect(await listDeletedItems(h.db, "demo")).toEqual([]);
  });

  it("keeps a deleted markup's number, so a restored one never shares it", async () => {
    const first = await markup();
    const second = await markup();
    await markups("DELETE", second.id);
    const third = await markup();
    expect([first.n, second.n, third.n]).toEqual([1, 2, 3]);
    await restoreItem(h.db, "markup", "demo", second.id);
    const all = (await (await markups("GET", "")).json()) as { markups: { n: number }[] };
    expect(all.markups.map((m) => m.n)).toEqual([1, 2, 3]);
  });

  it("can be restored on a closed site, where markups still work", async () => {
    const m = await markup();
    await markups("DELETE", m.id);
    await setSiteClosed(h.db, "demo", true);
    await restoreItem(h.db, "markup", "demo", m.id);
    expect(await ids(markups("GET", ""), "markups")).toEqual([m.id]);
  });
});

describe("deleting permanently, before 30 days", () => {
  it("removes a deleted photo or plan with its files, and nothing else", async () => {
    const gone = await photo();
    const other = await photo();
    const live = await photo();
    const oldPlan = await plan();
    for (const id of [gone, other]) await media("DELETE", id);
    await plans("DELETE", oldPlan);
    expect(await purgeItem(h.env, "media", "demo", gone)).toBe(4);
    expect(await purgeItem(h.env, "plan", "demo", oldPlan)).toBe(2);
    expect(h.r2.keys(`sites/demo/panos/${gone}/`)).toEqual([]);
    expect(h.r2.keys(`sites/demo/overlays/${oldPlan}/`)).toEqual([]);
    expect(h.r2.keys(`sites/demo/panos/${other}/`)).toHaveLength(4);
    expect(h.r2.keys(`sites/demo/panos/${live}/`)).toHaveLength(4);
    expect((await listDeletedItems(h.db, "demo")).map((i) => i.id)).toEqual([other]);
    await expect(restoreItem(h.db, "media", "demo", gone)).rejects.toThrow("no longer in Recently deleted");
    await expect(purgeItem(h.env, "media", "demo", gone)).rejects.toThrow("no longer in Recently deleted");
  });

  it("refuses a live item, one of another site, and a photo or plan on a closed site", async () => {
    const live = await photo();
    await expect(purgeItem(h.env, "media", "demo", live)).rejects.toThrow("no longer in Recently deleted");
    expect(h.r2.keys(`sites/demo/panos/${live}/`)).toHaveLength(4);
    const id = await photo();
    await media("DELETE", id);
    await expect(purgeItem(h.env, "media", "nope", id)).rejects.toThrow("no longer in Recently deleted");
    await expect(purgeItem(h.env, "plan", "demo", id)).rejects.toThrow("no longer in Recently deleted");
    await setSiteClosed(h.db, "demo", true);
    await expect(purgeItem(h.env, "media", "demo", id)).rejects.toThrow("This site is closed");
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toHaveLength(4);
    expect((await listDeletedItems(h.db, "demo")).map((i) => i.id)).toEqual([id]);
  });

  it("removes a deleted markup, also on a closed site", async () => {
    const m = await markup();
    await markups("DELETE", m.id);
    await setSiteClosed(h.db, "demo", true);
    expect(await purgeItem(h.env, "markup", "demo", m.id)).toBe(0);
    expect(await listDeletedItems(h.db, "demo")).toEqual([]);
  });

  it("leaves no file behind when deleting the files fails: the daily sweep finishes it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await photo();
    const oldPlan = await plan();
    await media("DELETE", id);
    await plans("DELETE", oldPlan);
    h.r2.fail.delete = 1;
    await purgeItem(h.env, "media", "demo", id);
    h.r2.fail.list = 1;
    await purgeItem(h.env, "plan", "demo", oldPlan);
    // Gone from the list, files still there but written down.
    expect(await listDeletedItems(h.db, "demo")).toEqual([]);
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toHaveLength(4);
    expect(await waiting()).toEqual([`sites/demo/overlays/${oldPlan}/`, `sites/demo/panos/${id}/`]);

    expect((await runSweep(h.env)).leftovers).toEqual({ folders: 2, objects: 6, failed: 0 });
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toEqual([]);
    expect(h.r2.keys(`sites/demo/overlays/${oldPlan}/`)).toEqual([]);
    expect(await waiting()).toEqual([]);
  });

  it("writes nothing down when the item was not deleted, or when its files went", async () => {
    const id = await photo();
    await expect(purgeItem(h.env, "media", "demo", id)).rejects.toThrow("no longer in Recently deleted");
    expect(await waiting()).toEqual([]);
    await media("DELETE", id);
    await purgeItem(h.env, "media", "demo", id);
    expect(await waiting()).toEqual([]);
  });
});

describe("after 30 days", () => {
  it("one item's files failing doesn't stop the others, and they go the next day", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const made = [await photo(), await photo()];
    for (const id of made) await media("DELETE", id);
    await sql(`UPDATE panoramas SET deleted_at = datetime('now', '-31 days')`);
    h.r2.fail.delete = 1;
    expect(await purgeDeletedItems(h.env, new Date(), 25)).toEqual({ panoramas: 2, overlays: 0, markups: 0, objects: 4 });
    expect(h.r2.keys("sites/demo/panos/")).toHaveLength(4);
    h.r2.fail.delete = 1; // still failing the next day: it stays written down
    expect((await runSweep(h.env)).leftovers).toEqual({ folders: 0, objects: 0, failed: 1 });
    expect((await runSweep(h.env)).leftovers).toEqual({ folders: 1, objects: 4, failed: 0 });
    expect(h.r2.keys("sites/demo/panos/")).toEqual([]);
  });

  it("never removes the files of an item that is back (a backup put back), and crosses them off", async () => {
    const id = await photo();
    const kept = await plan();
    for (const prefix of [`sites/demo/panos/${id}/`, `sites/demo/overlays/${kept}/`])
      await sql(`INSERT INTO file_removals (prefix, at) VALUES (?, '2026-01-01 00:00:00')`, prefix);
    expect((await runSweep(h.env)).leftovers).toEqual({ folders: 0, objects: 0, failed: 0 });
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toHaveLength(4);
    expect(h.r2.keys(`sites/demo/overlays/${kept}/`)).toHaveLength(2);
    expect(await waiting()).toEqual([]);
  });

  it("only ever empties one photo's or plan's folder", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await photo();
    for (const bad of ["", "sites/", "sites/demo/", "sites/demo/panos/", "sites/demo/20261117/"])
      await sql(`INSERT INTO file_removals (prefix, at) VALUES (?, '2026-01-01 00:00:00')`, bad);
    expect((await runSweep(h.env)).leftovers).toEqual({ folders: 0, objects: 0, failed: 5 });
    expect(h.r2.keys(`sites/demo/panos/${id}/`)).toHaveLength(4);
  });

  it("the sweep removes the rows and files of items deleted that long ago, and no others", async () => {
    const oldPhoto = await photo();
    const newPhoto = await photo();
    const livePhoto = await photo();
    const oldPlan = await plan();
    const oldMarkup = await markup();
    const newMarkup = await markup();
    for (const id of [oldPhoto, newPhoto]) await media("DELETE", id);
    await plans("DELETE", oldPlan);
    for (const m of [oldMarkup, newMarkup]) await markups("DELETE", m.id);
    const longAgo = `datetime('now', '-31 days')`;
    await sql(`UPDATE panoramas SET deleted_at = ${longAgo} WHERE id = ?`, oldPhoto);
    await sql(`UPDATE overlays SET deleted_at = ${longAgo} WHERE id = ?`, oldPlan);
    await sql(`UPDATE markups SET deleted_at = ${longAgo} WHERE id = ?`, oldMarkup.id);
    expect((await listDeletedItems(h.db, "demo")).find((i) => i.id === oldPhoto)?.daysLeft).toBe(0);

    const summary = await runSweep(h.env);
    expect(summary.items).toEqual({ panoramas: 1, overlays: 1, markups: 1, objects: 6 });
    expect(h.r2.keys(`sites/demo/panos/${oldPhoto}/`)).toEqual([]);
    expect(h.r2.keys(`sites/demo/overlays/${oldPlan}/`)).toEqual([]);
    expect(h.r2.keys(`sites/demo/panos/${newPhoto}/`)).toHaveLength(4);
    expect(h.r2.keys(`sites/demo/panos/${livePhoto}/`)).toHaveLength(4);
    expect((await listDeletedItems(h.db, "demo")).map((i) => i.id).sort()).toEqual([newPhoto, newMarkup.id].sort());
    await expect(restoreItem(h.db, "media", "demo", oldPhoto)).rejects.toThrow("no longer in Recently deleted");
    // Twice is harmless.
    expect((await runSweep(h.env)).items).toEqual({ panoramas: 0, overlays: 0, markups: 0, objects: 0 });
  });

  it("handles a capped number per run", async () => {
    const made = [await markup(), await markup(), await markup()];
    for (const m of made) await markups("DELETE", m.id);
    await sql(`UPDATE markups SET deleted_at = datetime('now', '-31 days')`);
    expect((await purgeDeletedItems(h.env, new Date(), 2)).markups).toBe(2);
    expect((await purgeDeletedItems(h.env, new Date(), 2)).markups).toBe(1);
  });
});
