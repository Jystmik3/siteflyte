import type { Manifest, R2Credentials } from "./backup-lib.mjs";

export type RunResult = { status: number | null; out: string };
export type Run = (
  tool: "wrangler" | "rclone",
  args: string[],
  opts?: { env?: Record<string, string>; show?: boolean },
) => RunResult;
export function spawnTool(...a: Parameters<Run>): RunResult;
export function toolVersion(
  run: Run,
  tool: "wrangler" | "rclone",
): string | null;
export function backupCopy(o: {
  copy: { file: string; database: string; bucket: string };
  credentials: R2Credentials;
  folder: string;
  keepDays: number;
  skipUploads: boolean;
  dryRun: boolean;
  run: Run;
  now?: () => Date;
  log?: (line: string) => void;
  tools: Record<string, string | null>;
}): Manifest | null;
