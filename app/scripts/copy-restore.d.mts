import type { R2Credentials } from "./backup-lib.mjs";
import type { Run } from "./copy-backup.mjs";

export function restoreCopy(o: {
  name: string;
  into: string;
  folder: string;
  at: string | null;
  target: {
    file: string;
    database: string;
    bucket: string;
    domain: string | null;
  };
  credentials: R2Credentials;
  run: Run;
  confirm: () => Promise<boolean>;
  log?: (line: string) => void;
}): Promise<{ ok: boolean; problems: string[] }>;
