// A copy on a free trial: the command's SQL against the real tables, and the life of a new link.
import { beforeEach, describe, expect, it } from "vitest";
import { trialSql } from "../../scripts/trial-lib.mjs";
import { shareExpiry } from "./data";
import { testDb } from "./testDb";
import { onTrial, shareDays } from "./trial";

const T0 = 1_800_000_000_000;
let db: D1Database;
beforeEach(() => {
  db = testDb();
});

describe("the trial command", () => {
  it("starts and ends a trial, and logs both in the sign-in log", async () => {
    expect(await onTrial(db)).toBe(false);
    await db.exec(trialSql.start(T0));
    await db.exec(trialSql.start(T0 + 5)); // again: one row, the time replaced
    expect(await onTrial(db)).toBe(true);
    expect((await db.prepare(trialSql.status()).all()).results).toEqual([{ started_at: T0 + 5 }]);
    await db.exec(trialSql.end(T0 + 10));
    expect(await onTrial(db)).toBe(false);
    const log = (await db.prepare("SELECT kind, actor FROM auth_events ORDER BY at").all()).results;
    expect(log).toEqual([
      { kind: "trial_started", actor: "trial command" },
      { kind: "trial_started", actor: "trial command" },
      { kind: "trial_ended", actor: "trial command" },
    ]);
  });
});

describe("onTrial", () => {
  it("is false without the table, and does not hide another failure", async () => {
    await db.exec("DROP TABLE copy_trial");
    expect(await onTrial(db)).toBe(false);
    const broken = { prepare: () => ({ first: async () => { throw new Error("down"); } }) } as unknown as D1Database;
    await expect(onTrial(broken)).rejects.toThrow("down");
  });
});

describe("shareDays", () => {
  it("allows only 30 days during a trial", () => {
    expect(shareDays(30, true)).toBe(30);
    expect(shareDays(undefined, true)).toBe(30); // not the usual year
    for (const other of [1, 90, 365, "never"] as const) expect(() => shareDays(other, true)).toThrow("30 days");
    expect(shareExpiry(shareDays(undefined, true), T0)).toBe(new Date(T0 + 30 * 86_400_000).toISOString());
  });

  it("changes nothing outside a trial", () => {
    for (const days of [undefined, 1, 30, 90, 365, "never"] as const) expect(shareDays(days, false)).toBe(days);
  });
});
