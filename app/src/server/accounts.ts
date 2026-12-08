// Accounts: what the owner does on the Accounts page. Every function here is for an owner;
// the callers (src/serverFunctions/accounts.ts) check that before calling.
//
// Rules:
//   - People are added as an invite: a row that becomes active at their first sign-in,
//     within 7 days. An invite is tied to its email address and holds no secret.
//   - An owner cannot switch off, remove or lower their own account, so a copy always keeps
//     at least the owner who is making the change.
//     The database statement itself also refuses to take away the last working owner (two
//     owners acting on each other at the same moment).
//   - Switching off or removing an account ends its sessions in the same step.
import type { AppUser, Role } from "./session";
import { INVITE_TTL, endAllSessions, logEvent } from "./signin";

export type Account = {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** invited: has not signed in yet. expired: the invite ran out. off: switched off. */
  status: "active" | "invited" | "expired" | "off";
  inviteExpiresAt: number | null;
  lastSignInAt: number | null;
};

type Row = {
  id: string;
  email: string;
  name: string;
  role: Role;
  state: "invited" | "active";
  invite_expires_at: number | null;
  enabled: number;
  last_sign_in_at: number | null;
};
const COLUMNS = "id, email, name, role, state, invite_expires_at, enabled, last_sign_in_at";

function toAccount(row: Row, now: number): Account {
  const status = !row.enabled
    ? "off"
    : row.state === "active"
      ? "active"
      : (row.invite_expires_at ?? 0) > now
        ? "invited"
        : "expired";
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === "owner" ? "owner" : "staff",
    status,
    inviteExpiresAt: row.state === "invited" ? row.invite_expires_at : null,
    lastSignInAt: row.last_sign_in_at,
  };
}

export async function listAccounts(db: D1Database, now: number): Promise<Account[]> {
  const rows = await db.prepare(`SELECT ${COLUMNS} FROM users ORDER BY role, email`).all<Row>();
  return rows.results.map((r) => toAccount(r, now));
}

async function find(db: D1Database, id: string): Promise<Row> {
  const row = await db.prepare(`SELECT ${COLUMNS} FROM users WHERE id = ?`).bind(id).first<Row>();
  if (!row) throw new Error("That account no longer exists.");
  return row;
}

/** Why this owner may not make this change to this account, or null if they may. */
export function changeProblem(actor: Pick<AppUser, "id">, target: { id: string }, change: "off" | "remove" | "lower"): string | null {
  if (actor.id !== target.id) return null;
  if (change === "off") return "You can't switch off your own account.";
  if (change === "remove") return "You can't remove your own account.";
  return "You can't lower your own level. Another owner can.";
}

/** True for every account except the last active, switched-on owner. Part of each risky statement. */
const NOT_LAST_OWNER = `(role <> 'owner' OR enabled = 0 OR state <> 'active'
  OR (SELECT count(*) FROM users WHERE role = 'owner' AND enabled = 1 AND state = 'active') > 1)`;
const LAST_OWNER = "A copy needs at least one owner.";

/** Adds a person as an invite. The caller sends the invite email. */
export async function invite(
  db: D1Database,
  actor: AppUser,
  input: { email: string; name: string; role: Role },
  origin: string,
  now: number,
): Promise<Account> {
  const existing = await db.prepare(`SELECT id FROM users WHERE email = ?`).bind(input.email).first();
  if (existing) throw new Error(`${input.email} already has an account.`);
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO users (id, email, name, role, state, invite_expires_at, enabled, created_by, created_at)
       VALUES (?, ?, ?, ?, 'invited', ?, 1, ?, ?)`,
    )
    .bind(id, input.email, input.name, input.role, now + INVITE_TTL, actor.email, now)
    .run();
  await logEvent(db, { kind: "invite_sent", email: input.email, actor: actor.email, origin }, now);
  return toAccount(await find(db, id), now);
}

/** Gives an invite that has not been used another 7 days. The caller sends the email again. */
export async function renewInvite(db: D1Database, actor: AppUser, id: string, origin: string, now: number): Promise<Account> {
  const row = await find(db, id);
  if (row.state !== "invited") throw new Error(`${row.email} has already signed in.`);
  await db.prepare(`UPDATE users SET invite_expires_at = ? WHERE id = ? AND state = 'invited'`).bind(now + INVITE_TTL, id).run();
  await logEvent(db, { kind: "invite_sent", email: row.email, actor: actor.email, origin }, now);
  return toAccount(await find(db, id), now);
}

export async function setRole(db: D1Database, actor: AppUser, id: string, role: Role, origin: string, now: number): Promise<void> {
  const row = await find(db, id);
  if (row.role === role) return;
  const problem = role === "staff" ? changeProblem(actor, row, "lower") : null;
  if (problem) throw new Error(problem);
  const changed = await db
    .prepare(`UPDATE users SET role = ? WHERE id = ? AND (? = 'owner' OR ${NOT_LAST_OWNER}) RETURNING id`)
    .bind(role, id, role)
    .first();
  if (!changed) throw new Error(LAST_OWNER);
  await logEvent(db, { kind: "level_changed", email: row.email, actor: actor.email, origin }, now);
}

/** Switches an account off (ending its sessions at once) or back on. */
export async function setEnabled(db: D1Database, actor: AppUser, id: string, enabled: boolean, origin: string, now: number): Promise<void> {
  const row = await find(db, id);
  if (!enabled) {
    const problem = changeProblem(actor, row, "off");
    if (problem) throw new Error(problem);
  }
  const changed = await db
    .prepare(`UPDATE users SET enabled = ? WHERE id = ? AND (? = 1 OR ${NOT_LAST_OWNER}) RETURNING id`)
    .bind(enabled ? 1 : 0, id, enabled ? 1 : 0)
    .first();
  if (!changed) throw new Error(LAST_OWNER);
  if (!enabled) await endAllSessions(db, row);
  await logEvent(db, { kind: enabled ? "account_on" : "account_off", email: row.email, actor: actor.email, origin }, now);
}

/** Removes an account and its sessions. Their markups stay. */
export async function remove(db: D1Database, actor: AppUser, id: string, origin: string, now: number): Promise<void> {
  const row = await find(db, id);
  const problem = changeProblem(actor, row, "remove");
  if (problem) throw new Error(problem);
  const removed = await db.prepare(`DELETE FROM users WHERE id = ? AND ${NOT_LAST_OWNER} RETURNING id`).bind(id).first();
  if (!removed) throw new Error(LAST_OWNER);
  await endAllSessions(db, row);
  await logEvent(db, { kind: "account_removed", email: row.email, actor: actor.email, origin }, now);
}

/** Signs a person out on every device. They can sign in again with a new code. */
export async function signOutEverywhere(db: D1Database, actor: AppUser, id: string, origin: string, now: number): Promise<void> {
  const row = await find(db, id);
  await endAllSessions(db, row);
  await logEvent(db, { kind: "sign_out_everywhere", email: row.email, actor: actor.id === id ? "" : actor.email, origin }, now);
}

export type LogEntry = { id: string; at: number; kind: string; email: string; actor: string; origin: string };

/** The newest entries of the sign-in log. */
export async function listEvents(db: D1Database, limit = 200): Promise<LogEntry[]> {
  const rows = await db
    .prepare(`SELECT id, at, kind, email, actor, origin FROM auth_events ORDER BY at DESC, rowid DESC LIMIT ?`)
    .bind(limit)
    .all<LogEntry>();
  return rows.results;
}
