import { beforeEach, describe, expect, it } from "vitest";
import {
  CODE_MAX_TRIES,
  CODE_TTL,
  INVITE_TTL,
  LIMITS,
  SESSION_IDLE,
  SESSION_MAX,
  addressKey,
  allowCodeRequest as allowCodeRequestFor,
  allowCodeTry,
  coarseOrigin,
  codeHash,
  endAllSessions,
  endSession,
  issueCode as issueCodeFor,
  newCode,
  newToken,
  normalizeEmail,
  sessionUser,
  sha256Hex,
  verifyCode as verifyCodeFor,
} from "./signin";
import { testDb } from "./testDb";

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const DAY = 86_400_000;
const OWNER = "owner@example.com";

let db: D1Database;
beforeEach(() => {
  db = testDb();
});

const allowCodeRequest = async (d: D1Database, email: string, address: string, now: number) =>
  (await allowCodeRequestFor(d, email, address, now)).ok;
// Most tests act as one browser: R stands for the hash of its sign-in cookie.
const R = "browser-1";
const issueCode = (d: D1Database, email: string, origin: string, now: number, requester = R) =>
  issueCodeFor(d, email, origin, now, { requester });
const verifyCode = (d: D1Database, email: string, code: string, origin: string, now: number, requester: string | null = R) =>
  verifyCodeFor(d, email, code, origin, now, { requester });

async function addUser(
  email: string,
  over: Partial<{ role: string; state: string; enabled: number; invite_expires_at: number | null }> = {},
) {
  const u = { role: "staff", state: "active", enabled: 1, invite_expires_at: null, ...over };
  const id = `id-${email}`;
  await db
    .prepare(
      `INSERT INTO users (id, email, role, state, enabled, invite_expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'test', ?)`,
    )
    .bind(id, email, u.role, u.state, u.enabled, u.invite_expires_at, T0)
    .run();
  return id;
}
const count = async (table: string) =>
  (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const kinds = async () =>
  (await db.prepare(`SELECT kind FROM auth_events ORDER BY rowid`).all<{ kind: string }>()).results.map((r) => r.kind);
const wrong = (code: string) => (code === "000000" ? "000001" : "000000");

async function signIn(email: string, now = T0) {
  const issued = await issueCode(db, email, "", now);
  return (await verifyCode(db, email, issued!.code, "", now))!;
}

describe("small pieces", () => {
  it("normalizes plain email addresses and refuses the rest", () => {
    expect(normalizeEmail("  Owner@Example.COM ")).toBe(OWNER);
    for (const bad of [null, 5, "", "a", "a@b", "a b@c.com", "a@b.com\nbcc: x@y.com", "<a@b.com>", "a'@b.com", `${"x".repeat(250)}@b.com`])
      expect(normalizeEmail(bad)).toBeNull();
  });

  it("makes six-digit codes and 43-character tokens", () => {
    for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^\d{6}$/);
    expect(newToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(newToken());
  });

  it("ties a code's hash to its row and email", async () => {
    const h = await codeHash("id1", OWNER, "123456");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await codeHash("id2", OWNER, "123456")).not.toBe(h);
    expect(await codeHash("id1", "other@example.com", "123456")).not.toBe(h);
  });

  it("keys limits on the caller's address and logs only a coarse origin", () => {
    expect(addressKey(new Headers({ "cf-connecting-ip": "203.0.113.77" }))).toBe("203.0.113.77");
    expect(addressKey(new Headers({ "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" }))).toBe("2001:db8:1:2::/64");
    // Shorthand and full forms of one /64 give one key.
    for (const ip of ["2001:db8::1", "2001:db8::2", "2001:0db8:0:0:9:9:9:9", "2001:db8:0:0::5"])
      expect(addressKey(new Headers({ "cf-connecting-ip": ip }))).toBe("2001:db8:0:0::/64");
    expect(addressKey(new Headers({ "cf-connecting-ip": "::1" }))).toBe("0:0:0:0::/64");
    expect(addressKey(new Headers())).toBe("local");
    expect(coarseOrigin(new Headers({ "cf-connecting-ip": "203.0.113.77" }), "US")).toBe("US 203.0.113.x");
    expect(coarseOrigin(new Headers({ "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" }), "DE")).toBe("DE 2001:db8:1::");
    expect(coarseOrigin(new Headers(), "<script>")).toBe("");
  });
});

describe("codes", () => {
  it("signs in with the right code and stores neither the code nor the token", async () => {
    await addUser(OWNER, { role: "owner" });
    const { code } = (await issueCode(db, OWNER, "US 203.0.113.x", T0))!;
    const result = await verifyCode(db, OWNER, code, "US 203.0.113.x", T0 + MIN);
    expect(result?.user).toEqual({ id: `id-${OWNER}`, email: OWNER, role: "owner" });
    expect(await sessionUser(db, result!.token, T0 + MIN)).toEqual(result!.user);
    const stored = JSON.stringify([
      (await db.prepare(`SELECT * FROM sessions`).all()).results,
      (await db.prepare(`SELECT * FROM auth_events`).all()).results,
    ]);
    expect(stored).not.toContain(result!.token);
    expect(stored).not.toContain(code);
    expect(await kinds()).toEqual(["code_requested", "sign_in"]);
  });

  it("stores a code only as a hash", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    const row = (await db.prepare(`SELECT * FROM sign_in_codes`).first<Record<string, unknown>>())!;
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row.code_hash).toBe(await codeHash(String(row.id), OWNER, code));
  });

  it("issues nothing for an unknown, switched-off or expired-invite address", async () => {
    await addUser("off@example.com", { enabled: 0 });
    await addUser("late@example.com", { state: "invited", invite_expires_at: T0 - 1 });
    for (const email of ["nobody@example.com", "off@example.com", "late@example.com"])
      expect(await issueCode(db, email, "", T0)).toBeNull();
    expect(await count("sign_in_codes")).toBe(0);
    expect(await count("auth_events")).toBe(0);
  });

  it("refuses a wrong code and a malformed one", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    expect(await verifyCode(db, OWNER, wrong(code), "", T0)).toBeNull();
    for (const bad of ["", "12345", "1234567", "12345a", " 123456", "' OR 1=1 --"])
      expect(await verifyCode(db, OWNER, bad, "", T0)).toBeNull();
    expect(await count("sessions")).toBe(0);
    expect(await kinds()).toEqual(["code_requested", "code_failed"]);
  });

  it("refuses an expired code", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    expect(await verifyCode(db, OWNER, code, "", T0 + CODE_TTL)).toBeNull();
    expect(await verifyCode(db, OWNER, code, "", T0 + CODE_TTL - 1)).not.toBeNull();
  });

  it("works once: a used code is refused", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    expect(await verifyCode(db, OWNER, code, "", T0)).not.toBeNull();
    expect(await verifyCode(db, OWNER, code, "", T0)).toBeNull();
    expect(await count("sessions")).toBe(1);
  });

  it("gives one session when the same right code arrives twice at once", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    const results = await Promise.all([1, 2, 3, 4].map(() => verifyCode(db, OWNER, code, "", T0)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await count("sessions")).toBe(1);
  });

  it("dies after five tries, even when the sixth is right", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    for (let i = 0; i < CODE_MAX_TRIES; i++) expect(await verifyCode(db, OWNER, wrong(code), "", T0)).toBeNull();
    expect(await verifyCode(db, OWNER, code, "", T0)).toBeNull();
    expect(await count("sessions")).toBe(0);
  });

  it("counts parallel wrong tries: no more than five are spent", async () => {
    await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    await Promise.all(Array.from({ length: 20 }, () => verifyCode(db, OWNER, wrong(code), "", T0)));
    const row = (await db.prepare(`SELECT attempts FROM sign_in_codes`).first<{ attempts: number }>())!;
    expect(row.attempts).toBe(CODE_MAX_TRIES);
    expect(await verifyCode(db, OWNER, code, "", T0)).toBeNull();
  });

  it("cancels the earlier code when a new one is asked for", async () => {
    await addUser(OWNER);
    const first = (await issueCode(db, OWNER, "", T0))!;
    let second = (await issueCode(db, OWNER, "", T0 + 1))!;
    while (second.code === first.code) second = (await issueCode(db, OWNER, "", T0 + 2))!;
    expect(await count("sign_in_codes")).toBe(1);
    expect(await verifyCode(db, OWNER, first.code, "", T0 + 3)).toBeNull();
    expect(await verifyCode(db, OWNER, second.code, "", T0 + 3)).not.toBeNull();
  });

  it("does not let one person's code sign in another", async () => {
    await addUser(OWNER);
    await addUser("staff@example.com");
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    await issueCode(db, "staff@example.com", "", T0);
    // Same digits against the other account only works by a one-in-a-million coincidence.
    const other = await verifyCode(db, "staff@example.com", code, "", T0);
    if (other) expect(other.user.email).toBe("staff@example.com");
    expect((await verifyCode(db, OWNER, code, "", T0))?.user.email).toBe(OWNER);
  });

  it("refuses a code when the account was switched off after it was sent", async () => {
    const id = await addUser(OWNER);
    const { code } = (await issueCode(db, OWNER, "", T0))!;
    await db.prepare(`UPDATE users SET enabled = 0 WHERE id = ?`).bind(id).run();
    expect(await verifyCode(db, OWNER, code, "", T0)).toBeNull();
    expect(await count("sessions")).toBe(0);
  });
});

describe("invites", () => {
  it("become an active account at the first sign-in, within 7 days", async () => {
    await addUser("new@example.com", { state: "invited", invite_expires_at: T0 + INVITE_TTL });
    const { token } = await signIn("new@example.com", T0 + INVITE_TTL - MIN);
    expect(await sessionUser(db, token, T0 + INVITE_TTL)).not.toBeNull();
    const row = (await db.prepare(`SELECT state, invite_expires_at FROM users`).first<Record<string, unknown>>())!;
    expect(row).toEqual({ state: "active", invite_expires_at: null });
    expect(await kinds()).toContain("invite_accepted");
  });

  it("stop working after 7 days", async () => {
    await addUser("new@example.com", { state: "invited", invite_expires_at: T0 + INVITE_TTL });
    expect(await issueCode(db, "new@example.com", "", T0 + INVITE_TTL)).toBeNull();
  });
});

describe("a trial waiting for the first sign-in", () => {
  const started = async () =>
    (await db.prepare(`SELECT started_at FROM copy_trial`).first<{ started_at: number }>())?.started_at;

  it("starts its 14 days at the first code sign-in, and only once", async () => {
    await addUser(OWNER, { role: "owner" });
    await db.exec(`INSERT INTO copy_trial (id, started_at) VALUES (1, 0)`);
    await signIn(OWNER, T0 + DAY);
    expect(await started()).toBe(T0 + DAY);
    await signIn(OWNER, T0 + 2 * DAY);
    expect(await started()).toBe(T0 + DAY);
    expect(await kinds()).toEqual(["code_requested", "sign_in", "trial_started", "code_requested", "sign_in"]);
    const actor = await db.prepare(`SELECT actor, email FROM auth_events WHERE kind = 'trial_started'`).first();
    expect(actor).toEqual({ actor: "first sign-in", email: OWNER });
  });

  it("is not started by a support (recovery) sign-in", async () => {
    await addUser(OWNER, { role: "owner" });
    await db.exec(`INSERT INTO copy_trial (id, started_at) VALUES (1, 0)`);
    await db
      .prepare(`INSERT INTO sign_in_codes (id, email, code_hash, source, created_at, expires_at) VALUES ('rec', ?, ?, 'recovery', ?, ?)`)
      .bind(OWNER, await codeHash("rec", OWNER, "246810135790"), T0, T0 + CODE_TTL)
      .run();
    expect(await verifyCode(db, OWNER, "246810135790", "", T0)).not.toBeNull();
    expect(await started()).toBe(0);
  });

  it("leaves a copy that is not on a trial alone", async () => {
    await addUser(OWNER, { role: "owner" });
    await signIn(OWNER);
    expect(await count("copy_trial")).toBe(0);
    expect(await kinds()).toEqual(["code_requested", "sign_in"]);
  });
});

describe("recovery codes (written by the account command)", () => {
  async function recoveryCode(email: string, code: string, now: number) {
    await db
      .prepare(
        `INSERT INTO sign_in_codes (id, email, code_hash, source, created_at, expires_at) VALUES ('rec', ?, ?, 'recovery', ?, ?)`,
      )
      .bind(email, await codeHash("rec", email, code), now, now + CODE_TTL)
      .run();
  }

  it("sign in once and are marked as recovery in the log and on the session", async () => {
    await addUser(OWNER, { role: "owner" });
    await recoveryCode(OWNER, "246810135790", T0);
    expect(await verifyCode(db, OWNER, "246810135790", "", T0)).not.toBeNull();
    expect(await verifyCode(db, OWNER, "246810135790", "", T0)).toBeNull();
    expect(await kinds()).toEqual(["recovery_sign_in"]);
    expect((await db.prepare(`SELECT source FROM sessions`).first<{ source: string }>())!.source).toBe("recovery");
  });

  it("survive the person asking for an emailed code", async () => {
    await addUser(OWNER, { role: "owner" });
    await recoveryCode(OWNER, "246810135790", T0);
    await issueCode(db, OWNER, "", T0);
    expect(await verifyCode(db, OWNER, "246810135790", "", T0)).not.toBeNull();
  });

  it("do nothing for a switched-off account", async () => {
    await addUser(OWNER, { enabled: 0 });
    await recoveryCode(OWNER, "246810135790", T0);
    expect(await verifyCode(db, OWNER, "246810135790", "", T0)).toBeNull();
  });
});

describe("sessions", () => {
  it("refuses unknown, malformed and missing tokens", async () => {
    await addUser(OWNER);
    await signIn(OWNER);
    for (const t of [null, "", "x", newToken(), "a".repeat(43), `${"a".repeat(42)}'`])
      expect(await sessionUser(db, t, T0)).toBeNull();
  });

  it("lasts 30 days from the last use", async () => {
    await addUser(OWNER);
    const { token } = await signIn(OWNER);
    expect(await sessionUser(db, token, T0 + SESSION_IDLE - 1)).not.toBeNull();
    // That use extended it.
    expect(await sessionUser(db, token, T0 + SESSION_IDLE + 20 * DAY)).not.toBeNull();
    const idle = await signIn(OWNER, T0);
    expect(await sessionUser(db, idle.token, T0 + SESSION_IDLE)).toBeNull();
  });

  it("ends 90 days after the sign-in however much it is used", async () => {
    await addUser(OWNER);
    const { token } = await signIn(OWNER);
    for (let day = 1; day < 90; day++) expect(await sessionUser(db, token, T0 + day * DAY)).not.toBeNull();
    expect(await sessionUser(db, token, T0 + SESSION_MAX)).toBeNull();
  });

  it("stops at once when the account is switched off, and does not come back by itself", async () => {
    const id = await addUser(OWNER);
    const { token } = await signIn(OWNER);
    await db.prepare(`UPDATE users SET enabled = 0 WHERE id = ?`).bind(id).run();
    expect(await sessionUser(db, token, T0 + 1)).toBeNull();
  });

  it("stops when the account is removed", async () => {
    const id = await addUser(OWNER);
    const { token } = await signIn(OWNER);
    await db.prepare(`DELETE FROM users WHERE id = ?`).bind(id).run();
    expect(await sessionUser(db, token, T0 + 1)).toBeNull();
  });

  it("sign out ends this device only", async () => {
    await addUser(OWNER);
    const a = await signIn(OWNER);
    const b = await signIn(OWNER, T0 + 1);
    await endSession(db, a.token);
    expect(await sessionUser(db, a.token, T0 + 2)).toBeNull();
    expect(await sessionUser(db, b.token, T0 + 2)).not.toBeNull();
  });

  it("sign out everywhere ends every device and any waiting code", async () => {
    const id = await addUser(OWNER);
    await addUser("staff@example.com");
    const a = await signIn(OWNER);
    const b = await signIn(OWNER, T0 + 1);
    const other = await signIn("staff@example.com");
    const pending = (await issueCode(db, OWNER, "", T0 + 2))!;
    await endAllSessions(db, { id, email: OWNER });
    expect(await sessionUser(db, a.token, T0 + 3)).toBeNull();
    expect(await sessionUser(db, b.token, T0 + 3)).toBeNull();
    expect(await verifyCode(db, OWNER, pending.code, "", T0 + 3)).toBeNull();
    expect(await sessionUser(db, other.token, T0 + 3)).not.toBeNull();
  });

  it("gives a staff member the staff role", async () => {
    await addUser("staff@example.com");
    const { token } = await signIn("staff@example.com");
    expect((await sessionUser(db, token, T0))?.role).toBe("staff");
  });
});

describe("limits", () => {
  it("allows 3 code requests per email per 15 minutes, for any address", async () => {
    for (let i = 0; i < 3; i++) expect(await allowCodeRequest(db, OWNER, `10.0.0.${i}`, T0)).toBe(true);
    expect(await allowCodeRequest(db, OWNER, "10.0.0.9", T0)).toBe(false);
    // Another email is not affected; a new window opens later.
    expect(await allowCodeRequest(db, "other@example.com", "10.0.0.9", T0)).toBe(true);
    expect(await allowCodeRequest(db, OWNER, "10.0.0.9", T0 + 15 * MIN)).toBe(true);
  });

  it("allows 12 code requests per email per day", async () => {
    const dayStart = Math.floor(T0 / DAY) * DAY;
    let allowed = 0;
    for (let i = 0; i < 40; i++)
      if (await allowCodeRequest(db, OWNER, `10.0.${i}.1`, dayStart + i * 16 * MIN)) allowed++;
    expect(allowed).toBe(LIMITS.requestsPerEmail[1].max);
  });

  it("does not spend the day's allowance on requests the 15-minute limit refused", async () => {
    const dayStart = Math.floor(T0 / DAY) * DAY;
    for (let i = 0; i < 30; i++) await allowCodeRequest(db, OWNER, `10.0.${i}.1`, dayStart);
    // Three were allowed; the other 27 must not count toward the 12 a day.
    let allowed = 3;
    for (let w = 1; w <= 3; w++)
      for (let i = 0; i < 3; i++) if (await allowCodeRequest(db, OWNER, `10.9.${w}.${i}`, dayStart + w * 15 * MIN)) allowed++;
    expect(allowed).toBe(12);
  });

  it("allows 10 code requests per network address per 15 minutes", async () => {
    for (let i = 0; i < 10; i++) expect(await allowCodeRequest(db, `p${i}@example.com`, "10.1.1.1", T0)).toBe(true);
    expect(await allowCodeRequest(db, "p11@example.com", "10.1.1.1", T0)).toBe(false);
    expect(await allowCodeRequest(db, "p11@example.com", "10.1.1.2", T0)).toBe(true);
  });

  it("allows 30 code tries per network address per 15 minutes", async () => {
    for (let i = 0; i < 30; i++) expect(await allowCodeTry(db, "10.1.1.1", T0)).toBe(true);
    expect(await allowCodeTry(db, "10.1.1.1", T0)).toBe(false);
  });

  it("holds under parallel requests", async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => allowCodeRequest(db, OWNER, "10.1.1.1", T0)));
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it("stops sending after 60 emails in an hour", async () => {
    const hour = Math.floor(T0 / 3_600_000) * 3_600_000;
    for (let i = 0; i < 61; i++) await addUser(`u${i}@example.com`);
    for (let i = 0; i < 60; i++) expect(await issueCode(db, `u${i}@example.com`, "", hour)).not.toBeNull();
    expect(await issueCode(db, "u60@example.com", "", hour + 1)).toBeNull();
    expect(await kinds()).toContain("email_limit");
    expect(await issueCode(db, "u60@example.com", "", hour + 3_600_000)).not.toBeNull();
  });

  it("keeps no email address in the counters", async () => {
    await allowCodeRequest(db, OWNER, "10.1.1.1", T0);
    const keys = (await db.prepare(`SELECT key FROM rate_limits`).all<{ key: string }>()).results.map((r) => r.key);
    expect(keys.join()).not.toContain("owner");
    expect(keys.join()).toContain(await sha256Hex(OWNER));
  });

  it("clears old counters", async () => {
    await allowCodeRequest(db, OWNER, "10.1.1.1", T0);
    await allowCodeRequest(db, "other@example.com", "10.2.2.2", T0 + 3 * DAY);
    const keys = (await db.prepare(`SELECT key FROM rate_limits`).all<{ key: string }>()).results.map((r) => r.key);
    expect(keys.some((k) => k.includes("10.1.1.1"))).toBe(false);
  });
});
