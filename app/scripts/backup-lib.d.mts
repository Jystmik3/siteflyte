export const REMOTE: string;
export const BACKUP_USAGE: string;
export const RESTORE_USAGE: string;
export const RCLONE_INSTALL: string;
export function checkCopyName(name: unknown, label?: string): string;
export function stamp(date: Date): string;
export function stampDate(text: unknown): Date | null;
export function parseBackupArgs(argv: string[]): {
  all: boolean;
  name: string | null;
  to: string;
  keepDays: number;
  skipUploads: boolean;
  dryRun: boolean;
};
export function parseRestoreArgs(argv: string[]): {
  name: string;
  from: string;
  into: string;
  at: string | null;
  yes: boolean;
};
export function backupPaths(
  folder: string,
  name: string,
  runStamp: string,
): {
  root: string;
  d1Dir: string;
  d1File: string;
  current: string;
  changedRoot: string;
  changed: string;
  manifest: string;
};
export function pickExport(files: string[], at?: string | null): string;
export function selectExpired(o: {
  exports: string[];
  changed: string[];
  now: Date;
  keepDays: number;
  keepExports?: number;
}): { exports: string[]; changed: string[] };
export function checkExport(text: unknown): string | null;
export function accountIdFromConfig(text: unknown): string | null;
export type R2Credentials = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
};
export function r2Credentials(
  env: Record<string, string | undefined>,
  configAccountId?: string | null,
): R2Credentials;
export function rcloneEnv(c: R2Credentials): Record<string, string>;
export function maskEnv(env: Record<string, string>): Record<string, string>;
export function wranglerExportArgs(o: {
  database: string;
  config: string;
  output: string;
}): string[];
export function wranglerFileArgs(o: { config: string; file: string }): string[];
export function wranglerQueryArgs(o: { config: string; sql: string }): string[];
export function rcloneSyncArgs(o: {
  bucket: string;
  current: string;
  changed: string;
  skipUploads: boolean;
}): string[];
export function rcloneCopyArgs(o: {
  current: string;
  bucket: string;
}): string[];
export function rcloneSizeArgs(where: string): string[];
export function bucketPath(bucket: string): string;
export function parseRcloneSize(text: unknown): {
  count: number;
  bytes: number;
};
export function splitSql(text: unknown): string[];
export function parseInsert(stmt: string): {
  table: string;
  columns: string[];
  rows: string[][];
};
export function restoreSql(exportText: string): {
  sql: string;
  rows: Record<string, number>;
  migrations: string[];
};
export function countRowsSql(tables: string[]): string;
export function compareCounts(
  expected: Record<string, number>,
  row: Record<string, unknown> | undefined,
): { table: string; expected: number; found: number | null }[];
export function restoreRefusal(o: {
  name: string;
  into: string;
  source: { bucket?: string; database?: string } | null;
  target: { bucket: string; database: string };
  sites: number | null;
  bucket: { count: number; bytes: number };
  missingMigrations: string[];
}): string | null;
export function missingMigrations(source: string[], target: string[]): string[];
export function bytes(n: number): string;
export type Manifest = {
  format: number;
  copy: string;
  bucket: string;
  database: string;
  stamp: string;
  started: string;
  finished: string;
  ok: boolean;
  keepDays: number;
  d1: { ok: boolean; file: string | null; bytes: number; error: string | null };
  r2: {
    ok: boolean;
    rcloneExit: number | null;
    skipUploads: boolean;
    current: { count: number; bytes: number } | null;
    movedToChanged: number;
    changedFolder: string | null;
    error: string | null;
  };
  retention: { exports: string[]; changed: string[] };
  tools: Record<string, string | null>;
};
export function buildManifest(o: {
  copy: string;
  bucket: string;
  database: string;
  runStamp: string;
  started: Date;
  finished: Date;
  keepDays: number;
  skipUploads: boolean;
  d1: { ok: boolean; bytes?: number; error?: string | null };
  r2: {
    ok: boolean;
    exit?: number | null;
    current?: { count: number; bytes: number };
    moved?: number;
    error?: string | null;
  };
  retention?: { exports: string[]; changed: string[] };
  tools: Record<string, string | null>;
}): Manifest;
export function summaryLines(m: Manifest): string[];
