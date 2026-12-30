import { createServerFn } from "@tanstack/react-start";
import { ensureOwnerMiddleware, ensureUserMiddleware } from "@/server/middleware";
import { env } from "cloudflare:workers";
import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { shareLinks, siteEvents, sites } from "@/db/schema";
import { onTrial, shareDays } from "@/server/trial";
import { isOwner, siteAccess } from "@/server/access";
import { hashToken, listFlights, shareExpiry } from "@/server/data";
import { mediaDaysBySite, mediaLocation } from "@/server/mediaDays";
import type { AppUser } from "@/server/session";
import { dbTime, setSiteClosed } from "@/server/siteClosed";
import { listDeletedItems, purgeItem, restoreItem } from "@/server/itemTrash";
import { listTrash, purgeFlightNow, restoreFlight } from "@/server/trash";
import { canResetCrs, resetSiteCrs } from "@/server/siteCrs";
import { clearLeftovers, removeBlockers, removeSite as removeSiteNow } from "@/server/siteRemove";
import { siteLocation } from "@/server/siteLocation";

const codeInput = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{4}$/, "A site code is 4 letters or digits"),
});

/** Signed-in staff manage every site that exists. */
async function requireManager(user: AppUser, code: string) {
  if (!(await siteAccess(env, user, code)).manage)
    throw new Error("You can't manage this site.");
}

/** The site a share link belongs to, checked against requireManager. */
async function requireShareManager(user: AppUser, id: string) {
  const share = await db.query.shareLinks.findFirst({ where: eq(shareLinks.id, id) });
  if (!share) throw new Error("That link no longer exists.");
  await requireManager(user, share.siteCode);
}

/** Every site, for signed-in staff. */
export const getSites = createServerFn()
  .middleware([ensureUserMiddleware])
  .handler(async ({ context: { user } }) => {
    const rows = await db.select().from(sites).orderBy(asc(sites.code));
    const media = await mediaDaysBySite(db);
    // listFlights already fans out within each site; avoid multiplying that by every site.
    const withFlights = [];
    for (const s of rows) {
      const flights = await listFlights(env, s.code.toLowerCase());
      const last = flights.at(-1);
      const days = media.get(s.code) ?? [];
      withFlights.push({
        code: s.code,
        name: s.name,
        client: s.client,
        closedAt: s.closedAt,
        flights: flights.length,
        latest: last ? String(last.date) : null,
        latestDir: last ? String(last.dir) : null,
        // A new site's map has no Manage link until it has a flight, so the list carries one.
        // A site with no map (an inspection, say) is known by its photos.
        latestMedia: days.at(-1)?.dir ?? null,
        location: siteLocation(s.dsmGrid) ?? mediaLocation(days),
        manage: true,
      });
    }
    return {
      owner: isOwner(user),
      email: user.email,
      sites: withFlights,
    };
  });

export const createSite = createServerFn({ method: "POST" })
  .middleware([ensureUserMiddleware])
  .validator(
    codeInput.extend({
      name: z.string().trim().min(2).max(120),
      client: z.string().trim().max(120).optional(),
    }),
  )
  .handler(async ({ data, context: { user } }) => {
    const code = data.code.toUpperCase();
    const existing = await db.query.sites.findFirst({
      where: eq(sites.code, code),
    });
    if (existing) throw new Error(`${code} already exists.`);
    await clearLeftovers(env, code);
    // The site and its "created" event go in together: the count of sites for a month is
    // worked out from site_events (scripts/sites-lib.mjs).
    const at = dbTime(new Date());
    await db.batch([
      db.insert(sites).values({
        code,
        name: data.name,
        client: data.client || null,
        createdBy: user.email,
        createdAt: at,
      }),
      db.insert(siteEvents).values({ siteCode: code, kind: "created", at, by: user.email }),
    ]);
    return { code };
  });

/** One site, for the site page. Unknown and not-yours look the same. */
export const getSite = createServerFn()
  .middleware([ensureUserMiddleware])
  .validator(codeInput)
  .handler(async ({ data, context: { user } }) => {
    const code = data.code.toUpperCase();
    const access = await siteAccess(env, user, code);
    if (!access.open) return { found: false as const };
    const site = (await db.query.sites.findFirst({
      where: eq(sites.code, code),
    }))!;
    const flights = await listFlights(env, code.toLowerCase());
    const manage = access.manage;
    return {
      found: true as const,
      manage,
      // Only an owner may close or reopen a site.
      owner: isOwner(user),
      site: { code: site.code, name: site.name, client: site.client, closedAt: site.closedAt },
      // "Starts at" / "Ends at" on Add a video, only on copies whose config sets VIDEO_TRIM to "on".
      videoTrim: (env as { VIDEO_TRIM?: string }).VIDEO_TRIM === "on",
      // "Without a flight path" on Add a video (a finished cut, any drone), where VIDEO_NO_PATH is "on".
      videoNoPath: (env as { VIDEO_NO_PATH?: string }).VIDEO_NO_PATH === "on",
      // Where a video without a flight path is pinned unless the pilot gives a point.
      center: siteLocation(site.dsmGrid)?.center ?? null,
      flights: flights.map((f) => ({
        dir: String(f.dir),
        date: String(f.date),
        label: String(f.label ?? ""),
        layers: (f.layers as string[]) ?? [],
        // Live in 2D while the 3D converts, or after the 3D failed (the converter writes these).
        partial: f.partial === true,
        failed3d: f.failed3d === true,
      })),
      // The site's coordinate system, for the owner's "Reset coordinate system".
      crs: site.crsCode
        ? {
            code: site.crsCode,
            name: site.crsName || site.crsCode,
            canReset: manage && (await canResetCrs(env, code)),
            // For DXF plans and project coordinates (WET-75), worked out in the browser.
            proj4: site.crsProj4 || null,
            unit: (["ftUS", "ft", "m"].includes(site.crsUnit ?? "") ? site.crsUnit : null) as "ftUS" | "ft" | "m" | null,
            bounds: siteLocation(site.dsmGrid)?.bounds ?? null,
          }
        : null,
      // What an owner must delete before the site can be removed; null when that isn't offered.
      removeBlockers: isOwner(user) && !site.closedAt ? await removeBlockers(env, code) : null,
      // Deleted flights that can still be restored (owners restore; staff see the list).
      trash: manage ? await listTrash(db, code) : [],
      // Deleted photos, videos, plans and markups, restorable the same way.
      deletedItems: manage ? await listDeletedItems(env.DB, code) : [],
      // On a free trial a new share link can only last 30 days.
      trial: manage && (await onTrial(env.DB)),
      shares: manage
        ? await db
            .select({
              id: shareLinks.id,
              label: shareLinks.label,
              mode: shareLinks.mode,
              enabled: shareLinks.enabled,
              expiresAt: shareLinks.expiresAt,
              createdAt: shareLinks.createdAt,
              lastUsedAt: shareLinks.lastUsedAt,
            })
            .from(shareLinks)
            .where(eq(shareLinks.siteCode, code))
            .orderBy(desc(shareLinks.createdAt))
        : [],
    };
  });

/**
 * Closes a site (it stays online, read-only) or reopens it. Owners only: whoever runs the copy
 * for someone else counts open sites.
 */
export const closeSite = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(codeInput.extend({ closed: z.boolean() }))
  .handler(async ({ data, context: { user } }) => {
    return { closedAt: await setSiteClosed(env.DB, data.code, data.closed, new Date(), user.email) };
  });

/**
 * Removes an empty site for good (src/server/siteRemove.ts refuses one with anything on it).
 * Owners only.
 */
export const removeSite = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(codeInput)
  .handler(async ({ data, context: { user } }) => {
    await removeSiteNow(env, data.code, user.email);
    return { ok: true };
  });

/**
 * Removes a site's coordinate system, so the next flight uploaded sets it. Owners only, and
 * only while the site has no flights (src/server/siteCrs.ts enforces it).
 */
export const resetCoordinateSystem = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(codeInput)
  .handler(async ({ data }) => {
    await resetSiteCrs(env, data.code);
    return { ok: true };
  });

const trashInput = codeInput.extend({ id: z.string().uuid() });

/** Puts a deleted flight back (src/server/trash.ts). Owners only. */
export const restoreDeletedFlight = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(trashInput)
  .handler(async ({ data }) => {
    await restoreFlight(env, db, data.code, data.id);
    return { ok: true };
  });

/** Removes a deleted flight for good, ahead of its 30 days. Owners only. */
export const purgeDeletedFlight = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(trashInput)
  .handler(async ({ data }) => {
    await purgeFlightNow(env, db, data.code, data.id);
    return { ok: true };
  });

/**
 * Puts a deleted photo, panorama, video, plan or markup back (src/server/itemTrash.ts).
 * Owners only.
 */
export const restoreDeletedItem = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(trashInput.extend({ source: z.enum(["media", "plan", "markup"]) }))
  .handler(async ({ data }) => {
    await restoreItem(env.DB, data.source, data.code, data.id);
    return { ok: true };
  });

/** Removes a deleted photo, panorama, video, plan or markup for good, ahead of its 30 days. Owners only. */
export const purgeDeletedItem = createServerFn({ method: "POST" })
  .middleware([ensureOwnerMiddleware])
  .validator(trashInput.extend({ source: z.enum(["media", "plan", "markup"]) }))
  .handler(async ({ data }) => {
    await purgeItem(env, data.source, data.code, data.id);
    return { ok: true };
  });

/**
 * A new share link. "view" sees the site and its saved markups; "edit" may
 * also save and delete markups; "public" sees the map, photos and videos only.
 * `days` is how long it lasts: a number of days, or "never" for a link with no expiry. Left
 * out, the link lasts one year (shareExpiry in src/server/data.ts). During a free trial every
 * link lasts 30 days (src/server/trial.ts).
 * The token is returned once and never stored.
 */
export const createShare = createServerFn({ method: "POST" })
  .middleware([ensureUserMiddleware])
  .validator(
    codeInput.extend({
      label: z.string().trim().min(1).max(80),
      mode: z.enum(["view", "edit", "public"]).default("view"),
      days: z.union([z.number().int().min(1).max(3650), z.literal("never")]).optional(),
    }),
  )
  .handler(async ({ data, context: { user } }) => {
    await requireManager(user, data.code);
    const days = shareDays(data.days, await onTrial(env.DB));
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const token = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    await db.insert(shareLinks).values({
      id: crypto.randomUUID(),
      siteCode: data.code.toUpperCase(),
      tokenHash: await hashToken(token),
      label: data.label,
      mode: data.mode,
      expiresAt: shareExpiry(days),
      createdBy: user.email,
    });
    return { path: `/s/${token}` };
  });

export const setShareEnabled = createServerFn({ method: "POST" })
  .middleware([ensureUserMiddleware])
  .validator(z.object({ id: z.string().uuid(), enabled: z.boolean() }))
  .handler(async ({ data, context: { user } }) => {
    await requireShareManager(user, data.id);
    await db
      .update(shareLinks)
      .set({ enabled: data.enabled })
      .where(eq(shareLinks.id, data.id));
    return { ok: true };
  });

export const deleteShare = createServerFn({ method: "POST" })
  .middleware([ensureUserMiddleware])
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data, context: { user } }) => {
    await requireShareManager(user, data.id);
    await db.delete(shareLinks).where(eq(shareLinks.id, data.id));
    return { ok: true };
  });
