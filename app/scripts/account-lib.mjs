// The parts of the account command that can be tested without a database (see
// src/server/accountCommand.test.ts). The hashing and the email rule must match
// src/server/signin.ts exactly.
import { createHash, randomInt, randomUUID } from "node:crypto";

const MINUTE = 60_000;
const CODE_TTL = 10 * MINUTE;

export function normalizeEmail(input) {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (email.length > 254) return null;
  if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return null;
  return email;
}

export function newCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function codeHash(id, email, code) {
  return createHash("sha256").update(`siteflyte-code:${id}:${email}:${code}`).digest("hex");
}

/** A SQL text literal. Emails are already limited to plain characters; this is the second lock. */
function q(text) {
  return `'${String(text).replace(/'/g, "''")}'`;
}

function event(kind, email, now) {
  return `INSERT INTO auth_events (id, at, kind, email, actor, origin) VALUES (${q(randomUUID())}, ${now}, ${q(kind)}, ${q(email)}, 'account command', '');`;
}

export const sqlFor = {
  /** Creates the owner, or makes an existing account an active, switched-on owner. */
  owner(email, now) {
    return {
      sql: [
        `INSERT INTO users (id, email, name, role, state, invite_expires_at, enabled, created_by, created_at)
           VALUES (${q(randomUUID())}, ${q(email)}, '', 'owner', 'active', NULL, 1, 'account command', ${now})
           ON CONFLICT (email) DO UPDATE SET role = 'owner', state = 'active', invite_expires_at = NULL, enabled = 1;`,
        event("owner_created", email, now),
      ].join("\n"),
      done: `${email} is an owner. They can now sign in on the copy's sign-in page with a code sent to that address.`,
    };
  },

  /** A one-time code for an existing, switched-on account. It does nothing for any other address. */
  code(email, code, now) {
    const id = randomUUID();
    return {
      sql: [
        `DELETE FROM sign_in_codes WHERE email = ${q(email)} AND source = 'recovery';`,
        `INSERT INTO sign_in_codes (id, email, code_hash, source, created_at, expires_at)
           SELECT ${q(id)}, ${q(email)}, ${q(codeHash(id, email, code))}, 'recovery', ${now}, ${now + CODE_TTL}
           WHERE EXISTS (SELECT 1 FROM users WHERE email = ${q(email)} AND enabled = 1
             AND (state = 'active' OR invite_expires_at > ${now}));`,
        event("recovery_code_issued", email, now),
      ].join("\n"),
      done: [
        `One-time code for ${email}: ${code}`,
        `It works once, for 10 minutes. On the sign-in page, enter ${email}, choose "I already have a code", and enter it.`,
        `(If ${email} has no switched-on account on this copy, or an invite that has run out, the code does nothing.)`,
        `This is recorded in the copy's sign-in log.`,
      ].join("\n"),
    };
  },

  /** Changes an account's email address and signs it out everywhere. */
  email(from, to, now) {
    return {
      sql: [
        `UPDATE users SET email = ${q(to)} WHERE email = ${q(from)};`,
        `DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ${q(to)});`,
        `DELETE FROM sign_in_codes WHERE email IN (${q(from)}, ${q(to)});`,
        event("email_changed", to, now),
      ].join("\n"),
      done: `If ${from} had an account, it now signs in as ${to}, and was signed out everywhere. (The command fails if ${to} already has an account.)`,
    };
  },
};
