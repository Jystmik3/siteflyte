// The record of conversion attempts (table job_attempts), for the owner's Usage panel.
//
// A flight job keeps only its latest attempt: a retry clears the time the attempt before it
// took, and canceling or clearing a job deletes its row. So each attempt is written here once
// when it ends, and these rows are never deleted. Whichever part of the app sees an attempt
// end first records it (the Manage page's poll or the daily sweep settling a conversion, a
// retry starting the next attempt, a job being removed); later calls for the same attempt
// change nothing.

export type AttemptOutcome = "done" | "failed" | "stalled" | "canceled" | "superseded";

/** What flights.ts writes as the error of a conversion that stopped responding. */
export const STALLED = "The conversion stopped responding. Retry it.";

type AttemptRow = {
  id: string;
  siteCode: string;
  dir: string;
  attempt: number;
  state: string;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  minutes: number | null;
};

/**
 * How a job's latest attempt ended, read from the job row: done, failed or stalled when the
 * row says so, else `otherwise` (the row no longer says: it was canceled, or is being started
 * again).
 */
export function outcomeOf(row: Pick<AttemptRow, "state" | "error">, otherwise: AttemptOutcome): AttemptOutcome {
  if (row.state === "done") return "done";
  if (row.state === "failed") return (row.error ?? "").startsWith(STALLED) ? "stalled" : "failed";
  return otherwise;
}

/**
 * Records the job's latest attempt, unless it is already on record. A job that never started
 * converting (attempt 0) has nothing to record. Returns whether a row was added.
 */
export async function recordAttempt(
  db: D1Database,
  row: Omit<AttemptRow, "state" | "error">,
  outcome: AttemptOutcome,
): Promise<boolean> {
  if (!(row.attempt > 0)) return false;
  const added = await db
    .prepare(
      `INSERT OR IGNORE INTO job_attempts (job_id, site_code, dir, attempt, started_at, ended_at, minutes, outcome)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(row.id, row.siteCode.toUpperCase(), row.dir, row.attempt, row.startedAt, row.finishedAt, row.minutes, outcome)
    .first();
  return added !== null;
}
