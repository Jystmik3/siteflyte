// Who may do what.
//
//   owner   controls accounts and settings; opens and manages every site.
//   staff   does site work: opens and manages every site.
//   clients never have accounts: they open one site through a share link (src/server/data.ts).
//
// Who is signed in comes from src/server/session.ts. Account changes (src/server/accounts.ts)
// are for owners only, enforced by ensureOwnerMiddleware (src/server/middleware.ts).
//
// The pilots and site_members tables from the earlier hosted version are left in the database
// untouched and are no longer read.
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schema";
import type { AppUser } from "./session";

type Env = { DB: D1Database };

export function isOwner(user: Pick<AppUser, "role">): boolean {
  return user.role === "owner";
}

/** Name a signed-in person's markups are signed with: the organization, never an email. */
export function markupBy(orgName: string | undefined): string {
  return orgName?.trim() || "SiteFlyte";
}

export type SiteAccess = { open: boolean; manage: boolean };

/** May this signed-in person open and manage the site. Unknown sites: neither. */
export async function siteAccess(env: Env, _user: AppUser, code: string): Promise<SiteAccess> {
  const site = await drizzle(env.DB, { schema }).query.sites.findFirst({
    where: eq(schema.sites.code, code.toUpperCase()),
  });
  return { open: Boolean(site), manage: Boolean(site) };
}
