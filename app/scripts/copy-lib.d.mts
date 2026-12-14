export function copyNames(name: unknown): {
  worker: string;
  database: string;
  bucket: string;
  converter: string;
  config: string;
};
export function checkDomain(domain: unknown): string;
export function checkEmailFrom(address: unknown): string;
export function checkText(label: string, value: unknown): string;
export function newKey(): string;
export function stripJsonc(text: string): string;
export function setVar(text: string, key: string, value: string): string;
export function renderConfig(
  template: string,
  settings: {
    name: string;
    worker: string;
    database: string;
    databaseId: string;
    bucket: string;
    domain: string;
    vars?: Record<string, string>;
  },
): string;
export function readCopyConfig(text: string): {
  worker: string;
  database: string;
  databaseId: string;
  bucket: string;
  domain: string | null;
  converterUrl: string;
  converter: string | null;
};
export function converterAddress(
  log: unknown,
  converter: string,
): string | null;
export function repoFromRemote(
  url: unknown,
): { owner: string; repo: string } | null;
export function databaseIdFrom(
  listOutput: unknown,
  name: string,
): string | null;
export function parseArgs(
  argv: string[],
  spec: { values?: string[]; flags?: string[] },
): { args: string[]; opts: Record<string, string | true> };
export function withRetries<T>(
  once: () => Promise<T>,
  opts?: {
    tries?: number;
    again?: (error: unknown) => boolean;
    wait?: (ms: number) => Promise<unknown>;
  },
): Promise<T>;
export function sendOnce<T>(
  send: () => Promise<unknown>,
  started: () => Promise<T | null>,
  opts?: {
    tries?: number;
    again?: (error: unknown) => boolean;
    wait?: (ms: number) => Promise<unknown>;
  },
): Promise<T | null>;
