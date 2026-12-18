// The SQL of the pause command (scripts/copy-pause.mjs), kept apart so it can be tested
// against the real tables (src/server/pauseCommand.test.ts). The app reads the same table in
// src/server/pause.ts.
import { randomUUID } from "node:crypto";

/** A short note kept with the pause ("unpaid invoice 2027-02"): plain characters only. */
export function checkNote(note) {
  const text = String(note ?? "").trim();
  if (text.length > 100 || !/^[A-Za-z0-9 .,:#()/-]*$/.test(text))
    throw new Error("--note may hold up to 100 letters, digits, spaces and . , : # ( ) / -");
  return text;
}

const q = (text) => `'${String(text).replace(/'/g, "''")}'`;

/** A line in the copy's sign-in log, so the owner's log shows when the copy was paused and resumed. */
const event = (kind, now) =>
  `INSERT INTO auth_events (id, at, kind, email, actor, origin) VALUES (${q(randomUUID())}, ${now}, ${q(kind)}, '', 'pause command', '');`;

export const pauseSql = {
  /** Pauses the copy (again, if it already is: the time and note are replaced). */
  pause: (note, now) =>
    [
      `INSERT INTO copy_pause (id, paused_at, note) VALUES (1, ${now}, ${q(checkNote(note))}) ON CONFLICT(id) DO UPDATE SET paused_at = excluded.paused_at, note = excluded.note;`,
      event("copy_paused", now),
    ].join("\n"),
  /** Turns the copy back on. */
  resume: (now) => [`DELETE FROM copy_pause;`, event("copy_resumed", now)].join("\n"),
  /** Whether it is paused, since when, and why. */
  status: () => `SELECT paused_at, note FROM copy_pause LIMIT 1;`,
};
