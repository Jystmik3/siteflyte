export type SiteRow = { code: string; name?: string | null; created_at?: string | null; closed_at?: string | null };
export type SiteEventRow = { site_code: string; kind: string; at: string };
export type CountedSite = { code: string; name: string; created: Date | null; closedAt: Date | null; reopenedAt?: Date | null; removed?: true; openAtStart?: boolean; openedAt?: Date | null; openMs?: number; storage?: SiteStorage | null; over?: boolean };
export type SiteStorage = { bytes: number; countedAt: Date; gbPerMonth: number };
export type UsageRow = { site_code: string; bytes: number; computed_at: string };
export type Counted = { active: CountedSite[]; closed: CountedSite[]; later: CountedSite[] };
export type InvoiceKind = "" | "new" | "last";
export type Invoice = { kind: InvoiceKind; open: string[]; ahead: number; missed: number; additional: number; extras: number; amount: number };
export type Range = { start: Date; end: Date };
export type SnapshotSite = { code: string; name: string; added: string | null; closed: string | null; opened?: string | null; daysOpen?: number; storage?: { bytes: number; countedAt: string | null; gbPerMonth: number } | null; over?: true };
export type Snapshot = {
  copy: string;
  month: string;
  timeZone: string;
  rule: string;
  invoice: string;
  countedFrom: string | null;
  countedTo: string | null;
  firstSite: number;
  eachAdditional: number;
  takenAt: string;
  fromHistory: boolean;
  openOnBillingDay: string[];
  monthAhead: number;
  missedFirstSite: number;
  additionalSites: number;
  additionalAmount: number;
  activeSites: number;
  amount: number;
  active: SnapshotSite[];
  closed: SnapshotSite[];
  later: SnapshotSite[];
};
export type Pricing = { first: number; extra: number };
export const RULE: string;
export const PRICING: Readonly<Pricing>;
export const GB_PER_MONTH: number;
export function addStorage(counted: Counted, rows: SiteRow[], usage: UsageRow[] | null): Counted;
export function openSitesAt(rows: SiteRow[], at: Date, events?: SiteEventRow[] | null): string[];
export function invoiceOf(counted: Counted, open: string[], options?: { pricing?: Pricing; kind?: InvoiceKind }): Invoice;
export function pricingText(pricing?: Pricing): string;
export function monthRange(month: unknown, timeZone?: string): { month: string; start: Date; end: Date };
export function monthInvoiceRange(month: unknown, timeZone?: string): { month: string; start: Date; end: Date };
export function billingRange(date: unknown, timeZone?: string, day?: unknown): { month: string; start: Date; end: Date; period: true; unsure: boolean };
export function currentMonth(now?: Date, timeZone?: string): string;
export function dbInstant(text: unknown): Date | null;
export function openSpans(row: SiteRow, events?: { kind: string; at: string }[] | null): { created: Date | null; spans: [Date, Date | null][] };
export function countSites(rows: SiteRow[], range: { start: Date; end: Date }, events?: SiteEventRow[] | null): Counted;
export function snapshotOf(
  name: string,
  counted: Counted,
  invoice: Invoice,
  options: { month: string; range?: Range | null; timeZone?: string; pricing?: Pricing; takenAt?: Date; history?: boolean },
): Snapshot;
export function snapshotFile(name: string, month: string): string;
export function compareSnapshots(before: (Partial<Snapshot> & { price?: number }) | null | undefined, now: Snapshot): { same: boolean; lines: string[] };
export function keepSnapshot(
  dir: string,
  snap: Snapshot,
): { file: string; written: true } | { file: string; written: false; before: Partial<Snapshot> | null; same: boolean; lines: string[] };
export function rowsFromWrangler(text: string): Record<string, unknown>[];
export function copyReport(name: string, counted: Counted, invoice: Invoice, options: { range: Range; pricing?: Pricing; timeZone?: string; note?: string }): string[];
