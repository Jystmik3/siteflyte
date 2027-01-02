// The SQL of the trial command (scripts/copy-trial.mjs), kept apart so it can be tested against
// the real tables (src/server/trial.test.ts). The app reads the same table in src/server/trial.ts.
import { randomUUID } from "node:crypto";

/** How long the free trial lasts, from the first sign-in (same as TRIAL_DAYS in src/server/trial.ts). */
export const TRIAL_DAYS = 14;

/** A line in the copy's sign-in log, so the owner's log shows when the trial was set and ended. */
const event = (kind, now) =>
  `INSERT INTO auth_events (id, at, kind, email, actor, origin) VALUES ('${randomUUID()}', ${now}, '${kind}', '', 'trial command', '');`;

/**
 * Someone has signed in to the copy before with an emailed code: then the trial starts now, not
 * at a first sign-in. Only those sign-ins leave a known device; a support (recovery) sign-in
 * does not, so it does not count (users.last_sign_in_at would).
 */
const signedIn = `EXISTS (SELECT 1 FROM known_devices)`;

export const trialSql = {
  /**
   * Marks the copy as on a trial. The 14 days start at the first sign-in (Michael 2027-01-01):
   * until then started_at is 0 and the app sets it when someone first signs in
   * (src/server/trial.ts, startTrialClock). If someone has already signed in, it starts now.
   * Run again, it starts over the same way.
   */
  start: (now) =>
    [
      `INSERT INTO copy_trial (id, started_at) VALUES (1, CASE WHEN ${signedIn} THEN ${now} ELSE 0 END) ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at;`,
      `INSERT INTO auth_events (id, at, kind, email, actor, origin) SELECT '${randomUUID()}', ${now}, CASE WHEN ${signedIn} THEN 'trial_started' ELSE 'trial_waiting' END, '', 'trial command', '';`,
    ].join("\n"),
  /** Takes the trial limit off. */
  end: (now) => [`DELETE FROM copy_trial;`, event("trial_ended", now)].join("\n"),
  /** Whether it is on a trial, and when its 14 days started (0: not yet, no one has signed in). */
  status: () => `SELECT started_at FROM copy_trial LIMIT 1;`,
};
