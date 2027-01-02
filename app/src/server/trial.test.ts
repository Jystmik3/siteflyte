// A copy on a free trial: the command's SQL against the real tables, and the life of a new link.
import { beforeEach, describe, expect, it } from "vitest";
import { trialSql } from "../../scripts/trial-lib.mjs";
import { shareExpiry } from "./data";
import { testDb } from "./testDb";
import { onTrial, shareDays, startTrialClock } from "./trial";

const T0 = 1_800_000_000_000;
let db: D1Database;
beforeEach(() => {
  db = testDb();
});

const status = async () => (await db.prepare(trialSql.status()).all()).results;
const log = async () => (await db.prepare("SELECT kind, actor FROM auth_events ORDER BY at").all()).results;
/** The copy's owner; `signedIn`: "code" left a known device, "recovery" (support) did not. */
async function owner(signedIn: "never" | "code" | "recovery") {
  await db
    .prepare(
      `INSERT INTO users (id, email, role, state, enabled, created_by, created_at, last_sign_in_at) VALUES ('o', 'o@example.com', 'owner', 'active', 1, 'test', ?, ?)`,
    )
    .bind(T0, signedIn === "never" ? null : T0 - 1)
    .run();
  if (signedIn === "code")
    await db.prepare(`INSERT INTO known_devices (token_hash, user_id, created_at, last_used_at) VALUES ('d', 'o', ?, ?)`).bind(T0 - 1, T0 - 1).run();
}

describe("the trial command", () => {
  it("on a copy no one has signed in to, waits for the first sign-in", async () => {
    await owner("never");
    expect(await onTrial(db)).toBe(false);
    await db.exec(trialSql.start(T0));
    expect(await onTrial(db)).toBe(true); // the 30-day link limit applies already
    expect(await status()).toEqual([{ started_at: 0 }]);
    expect(await startTrialClock(db, T0 + 7)).toBe(true);
    expect(await startTrialClock(db, T0 + 9)).toBe(false); // only the first sign-in starts it
    expect(await status()).toEqual([{ started_at: T0 + 7 }]);
    expect(await log()).toEqual([{ kind: "trial_waiting", actor: "trial command" }]);
  });

  it("on a copy someone has signed in to, starts at once; run again, starts over", async () => {
    await owner("code");
    await db.exec(trialSql.start(T0));
    await db.exec(trialSql.start(T0 + 5)); // again: one row, the time replaced
    expect(await status()).toEqual([{ started_at: T0 + 5 }]);
    expect(await startTrialClock(db, T0 + 9)).toBe(false);
    await db.exec(trialSql.end(T0 + 10));
    expect(await onTrial(db)).toBe(false);
    expect(await log()).toEqual([
      { kind: "trial_started", actor: "trial command" },
      { kind: "trial_started", actor: "trial command" },
      { kind: "trial_ended", actor: "trial command" },
    ]);
  });
});

describe("the trial command after only a support sign-in", () => {
  it("still waits for the client's own first sign-in", async () => {
    await owner("recovery");
    await db.exec(trialSql.start(T0));
    expect(await status()).toEqual([{ started_at: 0 }]);
  });
});

describe("startTrialClock", () => {
  it("does nothing without a trial or without the table", async () => {
    expect(await startTrialClock(db, T0)).toBe(false);
    await db.exec("DROP TABLE copy_trial");
    expect(await startTrialClock(db, T0)).toBe(false);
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
