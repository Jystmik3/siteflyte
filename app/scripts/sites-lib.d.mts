export type SiteRow = { code: string; name?: string | null; created_at?: string | null; closed_at?: string | null };
export type SiteEventRow = { site_code: string; kind: string; at: string };
export type CountedSite = { code: string; name: string; created: Date | null; closedAt: Date | null; reopenedAt?: Date | null; storage?: SiteStorage | null; over?: boolean };
export type SiteStorage = { bytes: number; countedAt: Date; gbPerMonth: number };
export type UsageRow = { site_code: string; bytes: number; computed_at: string };
export type Counted = { active: CountedSite[]; closed: CountedSite[]; later: CountedSite[] };
export type SnapshotSite = { code: string; name: string; added: string | null; closed: string | null; storage?: { bytes: number; countedAt: string | null; gbPerMonth: number } | null; over?: true };
export type Snapshot = {
  copy: string;
  month: string;
  timeZone: string;
  rule: string;
  firstSite: number;
  eachAdditional: number;
  takenAt: string;
  fromHistory: boolean;
  activeSites: number;
  amount: number;
  active: SnapshotSite[];
  closed: SnapshotSite[];
  later: SnapshotSite[];
};
export type Pricing = { first: number; extra: number };
export const RULE: string;
export const RULE_PERIOD: string;
export const PRICING: Readonly<Pricing>;
export const GB_PER_MONTH: number;
export function addStorage(counted: Counted, rows: SiteRow[], usage: UsageRow[] | null, limit?: number): Counted;
export function amountOf(n: number, pricing?: Pricing): number;
export function pricingText(pricing?: Pricing): string;
export function monthRange(month: unknown, timeZone?: string): { month: string; start: Date; end: Date };
export function periodRange(date: unknown, timeZone?: string): { month: string; start: Date; end: Date; period: true };
export function currentMonth(now?: Date, timeZone?: string): string;
export function dbInstant(text: unknown): Date | null;
export function openSpans(row: SiteRow, events?: { kind: string; at: string }[] | null): { created: Date | null; spans: [Date, Date | null][] };
export function countSites(rows: SiteRow[], range: { start: Date; end: Date }, events?: SiteEventRow[] | null): Counted;
export function snapshotOf(
  name: string,
  counted: Counted,
  options: { month: string; timeZone?: string; pricing?: Pricing; takenAt?: Date; history?: boolean; rule?: string },
): Snapshot;
export function snapshotFile(name: string, month: string): string;
export function compareSnapshots(before: (Partial<Snapshot> & { price?: number }) | null | undefined, now: Snapshot): { same: boolean; lines: string[] };
export function keepSnapshot(
  dir: string,
  snap: Snapshot,
): { file: string; written: true } | { file: string; written: false; before: Partial<Snapshot> | null; same: boolean; lines: string[] };
export function rowsFromWrangler(text: string): Record<string, unknown>[];
export function copyReport(name: string, counted: Counted, options: { pricing?: Pricing; timeZone?: string; note?: string; end?: Date | null; period?: boolean; limit?: number }): string[];
