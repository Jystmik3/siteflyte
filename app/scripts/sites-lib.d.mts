export type SiteRow = { code: string; name?: string | null; created_at?: string | null; closed_at?: string | null };
export type CountedSite = { code: string; name: string; created: Date | null; closedAt: Date | null };
export type Counted = { active: CountedSite[]; closed: CountedSite[]; later: CountedSite[] };
export function monthRange(month: unknown, timeZone?: string): { month: string; start: Date; end: Date };
export function currentMonth(now?: Date, timeZone?: string): string;
export function dbInstant(text: unknown): Date | null;
export function countSites(rows: SiteRow[], range: { start: Date; end: Date }): Counted;
export function rowsFromWrangler(text: string): Record<string, unknown>[];
export function copyReport(name: string, counted: Counted, options: { price: number; timeZone?: string; note?: string; end?: Date | null }): string[];
