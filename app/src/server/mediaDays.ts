import { and, eq, isNull, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import type { SiteLocation } from "./siteLocation";

/*
 * The days a site has photos, 360° panoramas or videos for, whether or not a flight (a map) is
 * published on them. An inspection may never have a map: the viewer shows such a day by its
 * media alone (viewer/flightfiles.js addMediaDays). Only finished, undeleted items count, the
 * same ones every visitor may already open.
 */

export type MediaDay = {
  dir: string; // yyyymmdd
  items: number;
  // Where they were taken (where a video starts), in degrees.
  south: number;
  west: number;
  north: number;
  east: number;
};

const p = schema.panoramas;
const live = and(eq(p.ready, true), isNull(p.deletedAt));
const columns = {
  dir: p.flightDir,
  items: sql<number>`count(*)`,
  south: sql<number>`min(${p.lat})`,
  west: sql<number>`min(${p.lon})`,
  north: sql<number>`max(${p.lat})`,
  east: sql<number>`max(${p.lon})`,
};

export async function mediaDays(db: DrizzleD1Database<typeof schema>, code: string): Promise<MediaDay[]> {
  return db
    .select(columns)
    .from(p)
    .where(and(eq(p.siteCode, code.toUpperCase()), live))
    .groupBy(p.flightDir)
    .orderBy(p.flightDir);
}

/** The same for every site at once, by site code. */
export async function mediaDaysBySite(db: DrizzleD1Database<typeof schema>): Promise<Map<string, MediaDay[]>> {
  const rows = await db
    .select({ site: p.siteCode, ...columns })
    .from(p)
    .where(live)
    .groupBy(p.siteCode, p.flightDir)
    .orderBy(p.siteCode, p.flightDir);
  const out = new Map<string, MediaDay[]>();
  for (const { site, ...day } of rows) out.set(site, [...(out.get(site) ?? []), day]);
  return out;
}

/** Where a site with no map is: around its photos. Null when it has none. */
export function mediaLocation(days: MediaDay[]): SiteLocation | null {
  if (!days.length) return null;
  const [south, north] = [Math.min(...days.map((d) => d.south)), Math.max(...days.map((d) => d.north))];
  const [west, east] = [Math.min(...days.map((d) => d.west)), Math.max(...days.map((d) => d.east))];
  return {
    center: [(west + east) / 2, (south + north) / 2],
    bounds: [
      [south, west],
      [north, east],
    ],
  };
}
