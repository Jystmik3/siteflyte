import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { mediaDays, mediaDaysBySite, mediaLocation } from "./mediaDays";
import { testDb } from "./testDb";

async function setup() {
  const d1 = testDb();
  const add = (id: string, site: string, dir: string, lat: number, lon: number, ready = 1, deleted: string | null = null) =>
    d1
      .prepare(
        "INSERT INTO panoramas (id, site_code, kind, flight_dir, lat, lon, width, height, ready, created_by, deleted_at) VALUES (?, ?, 'photo', ?, ?, ?, 10, 10, ?, 'o@example.test', ?)",
      )
      .bind(id, site, dir, lat, lon, ready, deleted)
      .run();
  await add("a", "POLE", "20261228", 39.1, -104.2);
  await add("b", "POLE", "20261228", 39.3, -104.1);
  await add("c", "POLE", "20261214", 39.2, -104.3);
  await add("d", "POLE", "20261229", 39.2, -104.3, 0); // still uploading
  await add("e", "POLE", "20261230", 39.2, -104.3, 1, "2026-12-30 10:00:00"); // deleted
  await add("f", "OTHER", "20261201", 40, -105);
  return drizzle(d1, { schema });
}

describe("days with photos, with or without a map", () => {
  it("lists each day once, oldest first, without unfinished or deleted items or other sites", async () => {
    const days = await mediaDays(await setup(), "pole");
    expect(days.map((d) => [d.dir, d.items])).toEqual([["20261214", 1], ["20261228", 2]]);
    expect(days[1]).toMatchObject({ south: 39.1, north: 39.3, west: -104.2, east: -104.1 });
  });

  it("groups every site's days by site", async () => {
    const all = await mediaDaysBySite(await setup());
    expect([...all.keys()].sort()).toEqual(["OTHER", "POLE"]);
    expect(all.get("POLE")!.map((d) => d.dir)).toEqual(["20261214", "20261228"]);
  });

  it("places a site with no map around its photos", async () => {
    const at = mediaLocation(await mediaDays(await setup(), "POLE"))!;
    expect(at.bounds).toEqual([[39.1, -104.3], [39.3, -104.1]]);
    expect(at.center[0]).toBeCloseTo(-104.2);
    expect(mediaLocation([])).toBeNull();
  });
});
