export const CONVERTER_PATHS: RegExp;
type Outcome = "done" | "failed" | "owed" | "not-needed" | null;
export type UpdateState = {
  revision: string;
  protocol: number | null;
  build: Outcome;
  migrations: Outcome;
  app: Outcome;
  converter: Outcome;
  check: Outcome;
  updatedAt: string | null;
  resumed?: boolean;
};
export type Health =
  | {
      ok: true;
      revision: string | null;
      protocol: number | null;
      migrations: string | null;
    }
  | { ok: false; problem: string };
export type ConverterVersion = { revision: string; protocol: number };
export function statePath(configFile: string): string;
export function parseState(text: string): UpdateState | null;
export function startState(
  prev: UpdateState | null,
  next: { revision: string; protocol: number },
): UpdateState;
export function mark(
  state: UpdateState,
  stage: "build" | "migrations" | "app" | "converter" | "check",
  outcome: Outcome,
  now?: Date,
): UpdateState;
export function stateText(state: UpdateState): string;
export function parseHealth(status: number, text: string): Health;
export function parseVersion(
  status: number,
  text: string,
): ConverterVersion | null;
export function commitOf(revision: string | null | undefined): string;
export function converterPlan(input: {
  hasConverter: boolean;
  flag: "on" | "off" | null;
  changed: boolean;
  state: UpdateState;
  converter: ConverterVersion | null;
  protocol: number;
}): { deploy: boolean; reasons: string[]; warning: string | null };
export function deployOrder(input: {
  deployed: number | null;
  protocol: number;
  converter: boolean;
}): { order: ("app" | "converter")[]; explain: string | null };
export function releaseProblems(input: {
  health: Health | null;
  converter?: ConverterVersion | null;
  revision: string;
  protocol: number;
  migration: string | null;
  converterDeployed: boolean;
}): string[];
export function newestMigration(fileNames: string[]): string | null;
export function uncommittedProblem(porcelain: string | null | undefined): string | null;
