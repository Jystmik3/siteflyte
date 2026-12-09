export function normalizeEmail(input: unknown): string | null;
export function newCode(): string;
export function shownCode(code: string): string;
export function codeHash(id: string, email: string, code: string): string;
type Plan = { sql: string; done: string };
export const sqlFor: {
  owner(email: string, now: number): Plan;
  code(email: string, code: string, now: number): Plan;
  email(from: string, to: string, now: number): Plan;
};
