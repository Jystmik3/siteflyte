export const SECURITY_HEADERS: Record<string, RegExp>;
export type SmokeResult = { name: string; ok: boolean; detail: string };
export function smoke(
  base: string,
  opts?: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<SmokeResult[]>;
export function report(
  base: string,
  results: SmokeResult[],
): { text: string; ok: boolean };
