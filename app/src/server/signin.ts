// Sign-in by emailed code: codes, sessions, limits and the sign-in log.
//
// How it works:
//   1. A person asks for a code (POST /auth/code). If their email is an account that may sign
//      in, a 6-digit code is emailed. The answer is the same whether or not it is.
//   2. They enter the code (POST /auth/verify). A right code, in time, creates a session: a
//      random token in a cookie, 30 days per device.
//   3. Every request looks its session up, and checks the account is still switched on.
//
// Getting in the way of someone else's sign-in (without getting in) is kept hard:
//   - An emailed code can be tried only by the browser that asked for it (a cookie set when it
//     asks; the code row keeps that cookie's hash). So a stranger can neither burn a person's
//     code with wrong tries nor cancel it by asking for another.
//   - A browser the person has signed in from before holds a "known device" cookie. It has its
//     own allowance of code requests and its own share of the hourly emails, so a stranger who
//     uses up the shared allowance for an address delays only browsers that are new to it.
//   - A recovery code (from the account command) is 12 digits, not 6: long enough that it
//     needs no try limit, so it cannot be burned either.
//
// What is stored: only hashes of codes and session tokens. A code is 6 digits, so its hash
// can be reversed by trying all million; it is protected by living 10 minutes, working once,
// and dying after 5 tries. A session token is 32 random bytes; its hash cannot be reversed.
//
// Nothing here creates an owner. The first owner comes from the account command
// (scripts/account.mjs), run by whoever controls the Cloudflare account.
//
// This file talks to D1 directly (no query builder), so each rule is one visible statement.
import { latestNews } from "@/news";
import type { AppUser, Role } from "./session";
import { startTrialClock } from "./trial";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A code works for this long. */
export const CODE_TTL = 10 * MINUTE;
/** An emailed code dies after this many tries, right or wrong. */
export const CODE_MAX_TRIES = 5;
/** A person's known devices: the newest this many are kept. */
export const KNOWN_DEVICES_MAX = 20;
/** A session ends after this long without use... */
export const SESSION_IDLE = 30 * DAY;
/** ...and after this long whatever its use: then a fresh code is needed. */
export const SESSION_MAX = 90 * DAY;
/** An invite must be used (a first sign-in) within this long. */
export const INVITE_TTL = 7 * DAY;
/** How often a session's "last used" time is written, at most. */
const SESSION_TOUCH = HOUR;
/** The sign-in log keeps this much history. */
const EVENT_KEEP = 180 * DAY;

type Limit = { windowMs: number; max: number };
/** Ceilings on code requests and tries. Each is counted in D1 (rate_limits). */
export const LIMITS = {
  /**
   * Code requests for one email address from browsers that are new to it, all together; and,
   * counted apart, from each browser that has signed in as it before.
   */
  requestsPerEmail: [
    { windowMs: 15 * MINUTE, max: 3 },
    { windowMs: DAY, max: 12 },
  ],
  /** Code requests from one network address. */
  requestsPerAddress: [{ windowMs: 15 * MINUTE, max: 10 }],
  /** Code tries from one network address. */
  triesPerAddress: [{ windowMs: 15 * MINUTE, max: 30 }],
  /** Emails this copy sends (codes and invites), so a flood cannot use up the allowance. */
  emails: [{ windowMs: HOUR, max: 60 }],
  /** The same ceiling again, kept apart, for codes asked for from a known device. */
  emailsKnown: [{ windowMs: HOUR, max: 60 }],
} satisfies Record<string, Limit[]>;

// ---------- small pieces

/** A trimmed, lowercase email address, or null if it does not look like one. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (email.length > 254) return null;
  // Plain characters only: no spaces, quotes, angle brackets or control characters.
  if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return null;
  return email;
}

/** Six digits, every value equally likely. */
export function newCode(): string {
  const buf = new Uint32Array(1);
  // 4,294,000,000 is the largest multiple of a million below 2^32: anything above is redrawn.
  do crypto.getRandomValues(buf);
  while (buf[0] >= 4_294_000_000);
  return String(buf[0] % 1_000_000).padStart(6, "0");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The stored form of a code. Tied to its row and email, so a hash cannot be moved between them. */
export function codeHash(id: string, email: string, code: string): Promise<string> {
  return sha256Hex(`siteflyte-code:${id}:${email}:${code}`);
}

/** A new session token: 32 random bytes, base64url (43 characters). */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Whether text has the shape of a token this copy makes (a cookie value worth looking up). */
export function isToken(text: string | null | undefined): text is string {
  return typeof text === "string" && TOKEN.test(text);
}

/** Compares two strings without stopping at the first difference. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- where a request came from

/**
 * The caller's network address, for the limits. Cloudflare sets CF-Connecting-IP itself on a
 * deployed copy; a caller cannot choose it. IPv6 is cut to its /64, the part one customer gets.
 */
export function addressKey(headers: Headers): string {
  const ip = (headers.get("cf-connecting-ip") ?? "").trim().toLowerCase();
  if (!ip) return "local";
  if (!ip.includes(":")) return ip.slice(0, 45);
  // Write the address out in full (the "::" shorthand stands for a run of zero groups), so
  // two addresses in one /64 always give the same key.
  const [head, tail = ""] = ip.split("::", 2);
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A coarse origin for the sign-in log: country and a shortened address, never the full one. */
export function coarseOrigin(headers: Headers, country: unknown): string {
  const ip = (headers.get("cf-connecting-ip") ?? "").trim().toLowerCase();
  let short = "";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) short = `${ip.split(".").slice(0, 3).join(".")}.x`;
  else if (/^[0-9a-f:]+$/.test(ip) && ip.includes(":")) short = `${ip.split(":").slice(0, 3).join(":")}::`;
  const where = typeof country === "string" && /^[A-Z0-9]{2}$/.test(country) ? country : "";
  return [where, short].filter(Boolean).join(" ");
}

// ---------- limits

/**
 * Counts one more use of `key` and says whether it is still within every limit. Each window is
 * a fixed block of time; the count and the check are one statement, so parallel requests
 * cannot slip past together. Limits are checked in order and counting stops at the first one
 * that refuses, so a request the short window turns away does not use up the long one.
 */
export async function withinLimit(db: D1Database, key: string, limits: Limit[], now: number): Promise<boolean> {
  for (const { windowMs, max } of limits) {
    const start = Math.floor(now / windowMs) * windowMs;
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
           window_start = ?2
         RETURNING count`,
      )
      .bind(`${key}|${windowMs}`, start)
      .first<{ count: number }>();
    if (!row || row.count > max) return false;
  }
  return true;
}

/**
 * The limits every code request passes, counted before the account is looked up, so the answer
 * is the same for an account and for an address nobody has.
 *
 * `device` is the request's known-device cookie, if any. When it belongs to this very email,
 * the request is counted against that device's own allowance instead of the one all strangers
 * share. Holding such a cookie means having signed in as that account before, so the check
 * tells its holder nothing new; for everyone else it comes out the same whatever the email.
 */
export async function allowCodeRequest(
  db: D1Database,
  email: string,
  address: string,
  now: number,
  device: string | null = null,
): Promise<{ ok: boolean; known: boolean }> {
  // Old counters go first: this keeps the table small however many addresses knock.
  await db.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(now - 2 * DAY).run();
  const byAddress = await withinLimit(db, `req-addr:${address}`, LIMITS.requestsPerAddress, now);
  if (!byAddress) return { ok: false, known: false };
  const deviceHash = isToken(device) ? await sha256Hex(device) : null;
  const known =
    deviceHash !== null &&
    (await db
      .prepare(
        `SELECT 1 FROM known_devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ? AND u.email = ?`,
      )
      .bind(deviceHash, email)
      .first()) !== null;
  const key = known ? `req-dev:${deviceHash}` : `req-email:${await sha256Hex(email)}`;
  return { ok: await withinLimit(db, key, LIMITS.requestsPerEmail, now), known };
}

export function allowCodeTry(db: D1Database, address: string, now: number): Promise<boolean> {
  return withinLimit(db, `try-addr:${address}`, LIMITS.triesPerAddress, now);
}

/**
 * Counts one outgoing email against the copy's hourly ceiling. Codes asked for from a known
 * device are counted apart, so a flood of requests from strangers cannot use up their share.
 */
export function allowEmail(db: D1Database, now: number, known = false): Promise<boolean> {
  return known ? withinLimit(db, "emails-known", LIMITS.emailsKnown, now) : withinLimit(db, "emails", LIMITS.emails, now);
}

// ---------- the sign-in log

export type AuthEventKind =
  | "code_requested"
  | "code_failed"
  | "sign_in"
  | "recovery_sign_in"
  | "sign_out"
  | "sign_out_everywhere"
  | "invite_sent"
  | "invite_accepted"
  | "level_changed"
  | "account_off"
  | "account_on"
  | "account_removed"
  | "email_failed"
  | "email_limit"
  // Written by the account command (scripts/account.mjs):
  | "owner_created"
  | "recovery_code_issued"
  | "email_changed"
  // Written by the trial command (scripts/copy-trial.mjs); trial_started also by the first
  // sign-in on a copy whose trial was waiting for it (trial.ts):
  | "trial_waiting"
  | "trial_started"
  | "trial_ended"
  // Written by the pause command (scripts/copy-pause.mjs):
  | "copy_paused"
  | "copy_resumed";

export async function logEvent(
  db: D1Database,
  event: { kind: AuthEventKind; email?: string; actor?: string; origin?: string },
  now: number,
): Promise<void> {
  await db
    .prepare(`INSERT INTO auth_events (id, at, kind, email, actor, origin) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), now, event.kind, event.email ?? "", event.actor ?? "", event.origin ?? "")
    .run();
}

// ---------- codes

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: Role;
  state: "invited" | "active";
  invite_expires_at: number | null;
  enabled: number;
};

/** The account for this email if it may sign in now: switched on, and active or invited in time. */
async function signInAccount(db: D1Database, email: string, now: number): Promise<UserRow | null> {
  return db
    .prepare(
      `SELECT id, email, name, role, state, invite_expires_at, enabled FROM users
       WHERE email = ? AND enabled = 1
         AND (state = 'active' OR (state = 'invited' AND invite_expires_at > ?))`,
    )
    .bind(email, now)
    .first<UserRow>();
}

/**
 * A fresh code for an account that may sign in; null for everyone else (unknown, switched off,
 * invite run out) and when the hourly email ceiling is hit. The caller emails the code. It is
 * never logged or stored in plain form.
 *
 * `by.requester` is the hash of the asking browser's sign-in cookie: only that browser can try
 * the code, and the new code replaces only the one that browser asked for before. Codes other
 * browsers asked for are left alone.
 */
export async function issueCode(
  db: D1Database,
  email: string,
  origin: string,
  now: number,
  by: { requester: string; known?: boolean },
): Promise<{ code: string } | null> {
  if (!by.requester) return null;
  const user = await signInAccount(db, email, now);
  if (!user) return null;
  if (!(await allowEmail(db, now, by.known === true))) {
    await logEvent(db, { kind: "email_limit", email, origin }, now);
    return null;
  }
  const id = crypto.randomUUID();
  const code = newCode();
  await db.batch([
    // The code this browser was emailed before stops working; so does every code that has run out.
    db
      .prepare(`DELETE FROM sign_in_codes WHERE (email = ? AND source = 'email' AND requester = ?) OR expires_at <= ?`)
      .bind(email, by.requester, now),
    db
      .prepare(
        `INSERT INTO sign_in_codes (id, email, code_hash, source, created_at, expires_at, requester)
         VALUES (?, ?, ?, 'email', ?, ?, ?)`,
      )
      .bind(id, email, await codeHash(id, email, code), now, now + CODE_TTL, by.requester),
  ]);
  await logEvent(db, { kind: "code_requested", email, origin }, now);
  return { code };
}

/** The two shapes a code can have: 6 digits (emailed) or 12 (a recovery code). */
const EMAILED_CODE = /^\d{6}$/;
const RECOVERY_CODE = /^\d{12}$/;

/**
 * Checks a code. On success: marks it used, activates an invited account, and starts a session
 * (the returned token goes in the cookie). Null for anything else, with no hint as to why.
 *
 * Six digits are tried only against the emailed code that this browser asked for
 * (`by.requester`, the hash of its sign-in cookie); twelve only against a recovery code.
 */
export async function verifyCode(
  db: D1Database,
  email: string,
  code: string,
  origin: string,
  now: number,
  by: {
    requester: string | null;
    /** The request's known-device cookie, if any. */
    device?: string | null;
    /** Runs the "failed code" log entry; the route defers it until after the answer has gone out. */
    later?: (work: Promise<void>) => unknown;
  },
): Promise<{ token: string; user: AppUser; device: string | null } | null> {
  const later = by.later ?? ((work: Promise<void>) => work);
  type Live = { id: string; code_hash: string; source: "email" | "recovery" };
  let live: Live[];
  if (EMAILED_CODE.test(code)) {
    if (!by.requester) return null;
    // Spend one try on this browser's live code, before looking at it. The count and its
    // ceiling are one statement, so parallel guesses cannot share a try.
    const rows = await db
      .prepare(
        `UPDATE sign_in_codes SET attempts = attempts + 1
         WHERE email = ? AND source = 'email' AND requester = ? AND used_at IS NULL AND expires_at > ? AND attempts < ?
         RETURNING id, code_hash, source`,
      )
      .bind(email, by.requester, now, CODE_MAX_TRIES)
      .all<Live>();
    live = rows.results;
  } else if (RECOVERY_CODE.test(code)) {
    // No try limit: a million million values in 10 minutes, behind the per-address limit on
    // tries, cannot be guessed, and a code with no limit cannot be burned by someone else.
    const rows = await db
      .prepare(
        `UPDATE sign_in_codes SET attempts = attempts + 1
         WHERE email = ? AND source = 'recovery' AND used_at IS NULL AND expires_at > ?
         RETURNING id, code_hash, source`,
      )
      .bind(email, now)
      .all<Live>();
    live = rows.results;
  } else return null;

  let match: Live | null = null;
  for (const row of live) {
    // No early exit: every live code is compared.
    if (sameText(row.code_hash, await codeHash(row.id, email, code))) match = row;
  }
  if (!match) {
    // Only a try against a real, live code is logged, and the answer does not wait for it:
    // otherwise the extra write would show that a code exists for this address.
    if (live.length > 0) await later(logEvent(db, { kind: "code_failed", email, origin }, now));
    return null;
  }
  // Used once: of two requests with the same right code, only the first gets a row back.
  const used = await db
    .prepare(`UPDATE sign_in_codes SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id`)
    .bind(now, match.id)
    .first<{ id: string }>();
  if (!used) return null;
  // The account may have been switched off since the code went out.
  const user = await signInAccount(db, email, now);
  if (!user) return null;

  const token = newToken();
  const source = match.source === "recovery" ? "recovery" : "code";
  await db.batch([
    db.prepare(`DELETE FROM sign_in_codes WHERE id = ?`).bind(match.id),
    db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).bind(now),
    db.prepare(`DELETE FROM auth_events WHERE at < ?`).bind(now - EVENT_KEEP),
    db
      // A first sign-in starts with every "What's new" note seen (newsSeen.ts).
      .prepare(
        `UPDATE users SET news_seen = CASE WHEN last_sign_in_at IS NULL THEN ? ELSE news_seen END,
           state = 'active', invite_expires_at = NULL, last_sign_in_at = ? WHERE id = ?`,
      )
      .bind(latestNews(), now, user.id),
    db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, source, created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), user.id, await sha256Hex(token), source, now, now, now + SESSION_IDLE),
  ]);
  // A recovery sign-in (support access, or the owner getting back in from a borrowed
  // computer) does not make the browser a known device.
  const device = source === "code" ? await rememberDevice(db, user.id, by.device ?? null, now) : null;
  if (user.state === "invited") await logEvent(db, { kind: "invite_accepted", email, origin }, now);
  await logEvent(db, { kind: source === "recovery" ? "recovery_sign_in" : "sign_in", email, origin }, now);
  // A support (recovery) sign-in does not start the client's trial. A failure here must not
  // cost the person the sign-in they just completed: it is logged and the next sign-in retries.
  if (source === "code") {
    try {
      if (await startTrialClock(db, now)) await logEvent(db, { kind: "trial_started", email, actor: "first sign-in", origin }, now);
    } catch (error) {
      console.error("The trial's start could not be recorded:", error);
    }
  }
  return { token, user: { id: user.id, email: user.email, role: user.role }, device };
}

/**
 * Marks this browser as one the person has signed in from. Returns a new known-device token
 * for its cookie, or null when the cookie it already holds is this person's and stays as it is.
 */
async function rememberDevice(db: D1Database, userId: string, held: string | null, now: number): Promise<string | null> {
  if (isToken(held)) {
    const kept = await db
      .prepare(`UPDATE known_devices SET last_used_at = ? WHERE token_hash = ? AND user_id = ? RETURNING token_hash`)
      .bind(now, await sha256Hex(held), userId)
      .first();
    if (kept) return null;
  }
  const device = newToken();
  await db.batch([
    db
      .prepare(`INSERT INTO known_devices (token_hash, user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)`)
      .bind(await sha256Hex(device), userId, now, now),
    db
      .prepare(
        `DELETE FROM known_devices WHERE user_id = ?1 AND token_hash NOT IN
           (SELECT token_hash FROM known_devices WHERE user_id = ?1 ORDER BY last_used_at DESC, rowid DESC LIMIT ?2)`,
      )
      .bind(userId, KNOWN_DEVICES_MAX),
  ]);
  return device;
}

// ---------- sessions

/**
 * The person a session token belongs to, or null. Checked on every request: the session must
 * not have run out, and the account must still be active and switched on.
 */
export async function sessionUser(db: D1Database, token: string | null, now: number): Promise<AppUser | null> {
  if (!isToken(token)) return null;
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.created_at, s.last_used_at, u.id, u.email, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.enabled = 1 AND u.state = 'active'`,
    )
    .bind(await sha256Hex(token), now)
    .first<{ session_id: string; created_at: number; last_used_at: number; id: string; email: string; role: Role }>();
  if (!row) return null;
  if (now - row.last_used_at > SESSION_TOUCH) {
    // Use extends it by 30 days, never past 90 days from the sign-in.
    const expires = Math.min(now + SESSION_IDLE, row.created_at + SESSION_MAX);
    await db
      .prepare(`UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?`)
      .bind(now, expires, row.session_id)
      .run();
  }
  return { id: row.id, email: row.email, role: row.role === "owner" ? "owner" : "staff" };
}

/** Ends the session of this token (this device). */
export async function endSession(db: D1Database, token: string | null): Promise<void> {
  if (!isToken(token)) return;
  await db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await sha256Hex(token)).run();
}

/**
 * Ends every session of a person, on every device, and any code waiting for them. Their known
 * devices are forgotten too: a lost or stolen computer goes back to being a stranger.
 */
export async function endAllSessions(db: D1Database, user: { id: string; email: string }): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(user.id),
    db.prepare(`DELETE FROM sign_in_codes WHERE email = ?`).bind(user.email),
    db.prepare(`DELETE FROM known_devices WHERE user_id = ?`).bind(user.id),
  ]);
}
