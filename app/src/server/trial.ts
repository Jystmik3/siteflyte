// A copy on a free trial. `pnpm copy:trial <name>` writes the one row of the copy_trial table and
// `pnpm copy:trial <name> --end` removes it. The app does not end a trial by itself: the limit
// stays until whoever hosts the copy says the client is on monthly billing.
//
// While the row is there, a new share link can only last 30 days. Links that already exist are
// left as they are, both when a trial starts and when it ends.

/** How long a share link made during a trial works. */
export const TRIAL_SHARE_DAYS = 30;

/** Whether the copy is on a trial. A copy without the table yet is not. */
export async function onTrial(db: D1Database): Promise<boolean> {
  try {
    return Boolean(await db.prepare("SELECT 1 AS one FROM copy_trial LIMIT 1").first());
  } catch (error) {
    if (/no such table/i.test(String(error))) return false;
    throw error;
  }
}

/**
 * The life a new share link gets: what was asked for, or 30 days during a trial. Asking for
 * another life during a trial is refused rather than quietly shortened.
 */
export function shareDays(days: number | "never" | undefined, trial: boolean): number | "never" | undefined {
  if (!trial) return days;
  if (days !== undefined && days !== TRIAL_SHARE_DAYS)
    throw new Error(`During the free trial a share link works for ${TRIAL_SHARE_DAYS} days. Reload the page and create the link again.`);
  return TRIAL_SHARE_DAYS;
}
