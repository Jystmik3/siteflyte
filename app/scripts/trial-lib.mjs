// The SQL of the trial command (scripts/copy-trial.mjs), kept apart so it can be tested against
// the real tables (src/server/trial.test.ts). The app reads the same table in src/server/trial.ts.
import { randomUUID } from "node:crypto";

/** A line in the copy's sign-in log, so the owner's log shows when the trial was set and ended. */
const event = (kind, now) =>
  `INSERT INTO auth_events (id, at, kind, email, actor, origin) VALUES ('${randomUUID()}', ${now}, '${kind}', '', 'trial command', '');`;

export const trialSql = {
  /** Marks the copy as on a trial (again, if it already is: the time is replaced). */
  start: (now) =>
    [
      `INSERT INTO copy_trial (id, started_at) VALUES (1, ${now}) ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at;`,
      event("trial_started", now),
    ].join("\n"),
  /** Takes the trial limit off. */
  end: (now) => [`DELETE FROM copy_trial;`, event("trial_ended", now)].join("\n"),
  /** Whether it is on a trial, and since when it was marked so. */
  status: () => `SELECT started_at FROM copy_trial LIMIT 1;`,
};
