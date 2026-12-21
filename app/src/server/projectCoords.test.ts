import { beforeEach, describe, expect, it } from "vitest";
import { handleProjectCoords, NO_SYSTEM_MESSAGE, parseCoordsBody, type ProjectCoords } from "./projectCoords";
import { testDb } from "./testDb";

const OWN = { origin: "https://portal.test", "sec-fetch-site": "same-origin", "content-type": "application/json" };
const CO_CENTRAL = "+proj=lcc +lat_0=37.8333333333333 +lon_0=-105.5 +lat_1=39.75 +lat_2=38.45 +x_0=914401.828803658 +y_0=304800.609601219 +ellps=GRS80 +units=us-ft +no_defs";
let db: D1Database;

function call(method: string, body?: unknown, code = "demo", admin = true) {
  const request = new Request(`https://portal.test/data/${code}/project-coords`, {
    method,
    headers: OWN,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handleProjectCoords(request, { DB: db }, { code, admin, by: "pilot@example.com" }, []);
}

// Shots in state plane, and the surveyor's same points scaled about 0,0 (ground coordinates).
const SHOTS: [number, number][] = [
  [3181099.9, 1612923.0],
  [3181480.2, 1612510.7],
  [3180820.6, 1612399.4],
  [3181350.3, 1613301.9],
];
const K = 1.00027677;
const pairs = (k = K) =>
  SHOTS.map(([x, y], i) => ({ name: `CP${i + 1}`, from: [x * k, y * k, null], to: [x, y, 6080], on: true }));

async function plan(id: string, transform: unknown, kind = "dxf") {
  await db
    .prepare(
      `INSERT INTO overlays (id, site_code, name, width, height, tiles, transform, kind, ready, created_by) VALUES (?, 'DEMO', 'p', 0, 0, '{}', ?, ?, 1, 'x')`,
    )
    .bind(id, transform === null ? null : JSON.stringify(transform), kind)
    .run();
}
const row = (id: string) => db.prepare(`SELECT transform, check_needed FROM overlays WHERE id = ?`).bind(id).first<{ transform: string; check_needed: number }>();

beforeEach(async () => {
  db = testDb();
  await db
    .prepare(`INSERT INTO sites (code, name, created_by, crs_code, crs_proj4, crs_unit) VALUES ('DEMO', 'Demo', 'x', 'EPSG:6428', ?, 'ftUS')`)
    .bind(CO_CENTRAL)
    .run();
  await db.prepare(`INSERT INTO sites (code, name, created_by) VALUES ('BARE', 'No system yet', 'x')`).run();
});

describe("reading a save", () => {
  it("takes pairs with or without heights, and refuses anything out of bounds", () => {
    expect(parseCoordsBody({ kind: "points", pairs: pairs(), replaceDrawings: false })?.pairs).toHaveLength(4);
    expect(parseCoordsBody({ kind: "points", pairs: [{ name: "a", from: [1, 2], to: [3, 4], on: true }] })).toMatchObject({
      pairs: [{ from: [1, 2, null], to: [3, 4, null] }],
      replaceDrawings: false,
    });
    expect(parseCoordsBody({ kind: "points", pairs: [] })).toBeNull();
    expect(parseCoordsBody({ kind: "guess", pairs: pairs() })).toBeNull();
    expect(parseCoordsBody({ kind: "points", pairs: [{ name: "a", from: [NaN, 2], to: [3, 4], on: true }] })).toBeNull();
    expect(parseCoordsBody({ kind: "points", pairs: [{ name: "x".repeat(81), from: [1, 2], to: [3, 4], on: true }] })).toBeNull();
    expect(parseCoordsBody({ kind: "points", pairs: pairs().map((p) => ({ ...p, on: false })) })).toBeNull();
    const many = Array.from({ length: 501 }, () => pairs()[0]);
    expect(parseCoordsBody({ kind: "points", pairs: many })).toBeNull();
  });
});

describe("a site's project coordinates", () => {
  it("keeps one current set and the earlier ones as history", async () => {
    expect(await (await call("GET")).json()).toEqual({ current: null, history: [] });
    expect((await call("POST", { kind: "points", pairs: pairs(), replaceDrawings: false })).status).toBe(201);
    const second = await call("POST", { kind: "points", pairs: pairs(1.0003), replaceDrawings: false });
    expect(second.status).toBe(201);
    const got = (await (await call("GET")).json()) as { current: ProjectCoords; history: ProjectCoords[] };
    expect(got.current.fit.scale).toBeCloseTo(1 / 1.0003, 9);
    expect(got.history).toHaveLength(1);
    expect(got.history[0].fit.scale).toBeCloseTo(1 / K, 9);
  });

  it("fits for itself and ignores a fit the page sends", async () => {
    const res = await call("POST", {
      kind: "points",
      pairs: pairs(),
      replaceDrawings: false,
      fit: { a: 5, b: 0, tx: 0, ty: 0 },
    });
    const { current } = (await res.json()) as { current: ProjectCoords };
    expect(current.fit.scale).toBeCloseTo(1 / K, 9);
    expect(current.verdict).toBe("modified");
    expect(current.strong).toBe(true);
  });

  it("moves only the drawings placed by the site's project coordinates, and asks for a check when the fit is weak", async () => {
    await plan("site-placed", { a: 1, b: 0, tx: 0, ty: 0, source: "site", coordsId: "old" });
    await plan("own-placed", { a: 1, b: 0, tx: 5, ty: 5, source: "own" });
    await plan("not-placed", null);
    const two = pairs().slice(0, 2);
    const res = await call("POST", { kind: "points", pairs: two, replaceDrawings: true });
    const body = (await res.json()) as { current: ProjectCoords; replaced: number };
    expect(body.replaced).toBe(1);
    expect(body.current.strong).toBe(false);
    const moved = await row("site-placed");
    expect(JSON.parse(moved!.transform)).toMatchObject({ source: "site", coordsId: body.current.id });
    expect(moved!.check_needed).toBe(1);
    expect(JSON.parse((await row("own-placed"))!.transform)).toMatchObject({ source: "own", tx: 5 });
    expect((await row("not-placed"))!.transform).toBeNull();
  });

  it("refuses a site with no coordinate system yet", async () => {
    const res = await call("POST", { kind: "points", pairs: pairs(), replaceDrawings: false }, "bare");
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(NO_SYSTEM_MESSAGE);
  });

  it("is not there for anyone but staff", async () => {
    expect((await call("GET", undefined, "demo", false)).status).toBe(404);
    expect((await call("POST", { kind: "points", pairs: pairs() }, "demo", false)).status).toBe(404);
  });

  it("refuses a bad save", async () => {
    const res = await call("POST", { kind: "points", pairs: [] });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Not valid project coordinates");
  });
});
