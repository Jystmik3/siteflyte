// Getting in the way of someone else's sign-in, and the other attacks tried in the session 3
// review (2026-12-08). Each test is one attack, run through the real routes against the
// D1 stand-in. "Victim" and "stranger" are two browsers: each keeps its own cookies.
import { beforeEach, describe, expect, it } from "vitest";
import { codeHash as commandHash, newCode as recoveryCode, shownCode, sqlFor } from "../../scripts/account-lib.mjs";
import { signOutEverywhere } from "./accounts";
import { handleAuth } from "./authRoutes";
import type { Mail } from "./email";
import { currentUser } from "./session";
import { CODE_TTL, KNOWN_DEVICES_MAX, LIMITS } from "./signin";
import { testDb } from "./testDb";

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const SITE = "https://demo.example.com";
const OWNER = "owner@example.com";
const STAFF = "staff@example.com";

let db: D1Database;
let sent: Mail[];
const env = () => ({ DB: db, ORG_NAME: "Sky Co" });

beforeEach(async () => {
  db = testDb();
  sent = [];
  for (const [id, email, role] of [["o1", OWNER, "owner"], ["s1", STAFF, "staff"]])
    await db
      .prepare(`INSERT INTO users (id, email, role, state, enabled, created_by, created_at) VALUES (?, ?, ?, 'active', 1, 't', ?)`)
      .bind(id, email, role, T0)
      .run();
});

/** A browser: it keeps the cookies it is given and sends them back. */
function browser(ip: string) {
  const jar = new Map<string, string>();
  async function post(path: string, body: unknown, now = T0) {
    const pending: Promise<unknown>[] = [];
    const request = new Request(SITE + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: SITE,
        "sec-fetch-site": "same-origin",
        "cf-connecting-ip": ip,
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: JSON.stringify(body),
    });
    const user = await currentUser(request, env());
    const response = (await handleAuth(request, env(), user, (work) => void pending.push(work), {
      mailer: async (mail) => void sent.push(mail),
      now,
    }))!;
    await Promise.all(pending);
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      const at = pair.indexOf("=");
      if (pair.slice(at + 1)) jar.set(pair.slice(0, at), pair.slice(at + 1));
      else jar.delete(pair.slice(0, at));
    }
    return response;
  }
  return {
    jar,
    ask: (email: string, now = T0) => post("/auth/code", { email }, now),
    enter: (email: string, code: string, now = T0) => post("/auth/verify", { email, code }, now),
    signOut: (everywhere = false, now = T0) => post("/auth/sign-out", { everywhere }, now),
    /** Asks for a code and enters it. */
    async signIn(email: string, now = T0) {
      const before = sent.length;
      await post("/auth/code", { email }, now);
      return post("/auth/verify", { email, code: codeIn(sent[before]) }, now);
    },
    who: () =>
      currentUser(new Request(`${SITE}/`, { headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } }), env()),
  };
}
const codeIn = (mail: Mail) => mail.text.match(/^\d{6}$/m)![0];
const wrong = (code: string) => (code === "000000" ? "000001" : "000000");
const count = async (table: string) => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
async function run(plan: { sql: string }) {
  for (const statement of plan.sql.split(/;\s*\n/)) if (statement.trim()) await db.prepare(statement).run();
}

describe("a stranger who knows someone's email address", () => {
  it("cannot burn that person's code with wrong tries", async () => {
    const victim = browser("203.0.113.1");
    const stranger = browser("198.51.100.1");
    await victim.ask(OWNER);
    const code = codeIn(sent[0]);
    for (let i = 0; i < 10; i++) expect((await stranger.enter(OWNER, wrong(code))).status).toBe(400);
    expect((await db.prepare(`SELECT attempts FROM sign_in_codes`).first<{ attempts: number }>())!.attempts).toBe(0);
    expect((await victim.enter(OWNER, code)).status).toBe(200);
  });

  it("cannot cancel that person's code by asking for another", async () => {
    const victim = browser("203.0.113.1");
    const stranger = browser("198.51.100.1");
    await victim.ask(OWNER);
    const code = codeIn(sent[0]);
    await stranger.ask(OWNER);
    expect((await victim.enter(OWNER, code)).status).toBe(200);
  });

  it("cannot use a code they did not ask for, even the right one", async () => {
    const victim = browser("203.0.113.1");
    const stranger = browser("198.51.100.1");
    await victim.ask(OWNER);
    const code = codeIn(sent[0]);
    expect((await stranger.enter(OWNER, code)).status).toBe(400);
    // Nor with a sign-in cookie of their own, from asking themselves.
    await stranger.ask(OWNER);
    expect((await stranger.enter(OWNER, code)).status).toBe(400);
    expect(await stranger.who()).toBeNull();
    // Their wrong try was spent on their own code, not the victim's.
    expect((await victim.enter(OWNER, code)).status).toBe(200);
  });

  it("still gets only 5 tries per code they ask for, and 3 codes per 15 minutes", async () => {
    const stranger = browser("198.51.100.1");
    let tries = 0;
    for (let round = 0; round < 5; round++) {
      const asked = await stranger.ask(OWNER);
      if (asked.status !== 200) break;
      const code = codeIn(sent[sent.length - 1]);
      for (let i = 0; i < 8; i++) {
        await stranger.enter(OWNER, wrong(code));
        tries++;
      }
      // The 6th and later tries hit a dead code: the right one no longer works.
      expect((await stranger.enter(OWNER, code)).status).toBe(400);
    }
    expect(sent).toHaveLength(3);
    expect(tries).toBe(24);
    expect(await count("sessions")).toBe(0);
  });

  it("can use up the shared code requests, but not those of a browser the person has used", async () => {
    const victim = browser("203.0.113.1");
    expect((await victim.signIn(OWNER)).status).toBe(200);
    await victim.signOut();
    const later = T0 + 20 * MIN;
    // Strangers, each from a different address, use up the address's shared allowance.
    for (let i = 0; i < LIMITS.requestsPerEmail[0].max; i++)
      expect((await browser(`198.51.100.${i}`).ask(OWNER, later)).status).toBe(200);
    expect((await browser("198.51.100.99").ask(OWNER, later)).status).toBe(429);
    // The browser the owner signed in from before is counted apart.
    sent = [];
    expect((await victim.signIn(OWNER, later)).status).toBe(200);
    expect(sent).toHaveLength(1);
    // A browser new to the owner is delayed (the known cost; recovery is the account command).
    expect((await browser("203.0.113.1").ask(OWNER, later)).status).toBe(429);
  });

  it("cannot use up the copy's hourly emails for people on a browser they have used", async () => {
    const victim = browser("203.0.113.1");
    await victim.signIn(OWNER);
    await victim.signOut();
    await db
      .prepare(`INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES (?, ?, ?)`)
      .bind(`emails|${60 * MIN}`, Math.floor(T0 / (60 * MIN)) * 60 * MIN, LIMITS.emails[0].max)
      .run();
    sent = [];
    await browser("198.51.100.1").ask(STAFF);
    expect(sent).toHaveLength(0);
    expect((await victim.signIn(OWNER)).status).toBe(200);
  });
});

describe("the known-device cookie", () => {
  it("is set at an emailed-code sign-in, host-bound and hidden from scripts, and stored only as a hash", async () => {
    const b = browser("203.0.113.1");
    const r = await b.signIn(OWNER);
    const cookie = r.headers.getSetCookie().find((c) => c.startsWith("__Host-sf_device="))!;
    expect(cookie).toMatch(/^__Host-sf_device=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/);
    const stored = await db.prepare(`SELECT token_hash, user_id FROM known_devices`).first<{ token_hash: string; user_id: string }>();
    expect(stored!.user_id).toBe("o1");
    expect(stored!.token_hash).not.toBe(b.jar.get("__Host-sf_device"));
    // The sign-in cookie has done its job and is cleared.
    expect(b.jar.has("__Host-sf_signin")).toBe(false);
  });

  it("is kept, not multiplied, when the same browser signs in again", async () => {
    const b = browser("203.0.113.1");
    await b.signIn(OWNER);
    const first = b.jar.get("__Host-sf_device");
    await b.signOut();
    await b.signIn(OWNER, T0 + 20 * MIN);
    expect(b.jar.get("__Host-sf_device")).toBe(first);
    expect(await count("known_devices")).toBe(1);
  });

  it("of one account gives no extra requests for another account", async () => {
    const staff = browser("203.0.113.5");
    await staff.signIn(STAFF);
    for (let i = 0; i < LIMITS.requestsPerEmail[0].max; i++) await browser(`198.51.100.${i}`).ask(OWNER);
    // The staff member's browser is a stranger to the owner's address.
    expect((await staff.ask(OWNER)).status).toBe(429);
  });

  it("answers a stranger the same whether or not the address has an account", async () => {
    const stranger = browser("198.51.100.1");
    stranger.jar.set("__Host-sf_device", "A".repeat(43));
    const known = await stranger.ask(OWNER);
    const unknown = await stranger.ask("nobody@example.com");
    expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()]);
    expect(known.headers.getSetCookie()).toHaveLength(1);
    expect(unknown.headers.getSetCookie()).toHaveLength(1);
  });

  it("is forgotten by sign out everywhere, by the person or by an owner", async () => {
    const b = browser("203.0.113.1");
    await b.signIn(OWNER);
    await b.signOut(true);
    expect(await count("known_devices")).toBe(0);
    const s = browser("203.0.113.2");
    await s.signIn(STAFF);
    await signOutEverywhere(db, { id: "o1", email: OWNER, role: "owner" }, "s1", "", T0);
    expect(await count("known_devices")).toBe(0);
    expect(await s.who()).toBeNull();
  });

  it(`keeps a person's newest ${KNOWN_DEVICES_MAX} devices`, async () => {
    for (let i = 0; i < KNOWN_DEVICES_MAX + 2; i++)
      await db
        .prepare(`INSERT INTO known_devices (token_hash, user_id, created_at, last_used_at) VALUES (?, 'o1', ?, ?)`)
        .bind(`old-${i}`, T0 - 1000 + i, T0 - 1000 + i)
        .run();
    await browser("203.0.113.1").signIn(OWNER);
    // The oldest go; the one just made stays.
    expect(await db.prepare(`SELECT 1 FROM known_devices WHERE token_hash IN ('old-0', 'old-1', 'old-2')`).first()).toBeNull();
    expect(await count("known_devices")).toBe(KNOWN_DEVICES_MAX);
  });
});

describe("recovery codes", () => {
  async function issue(email = OWNER, now = T0) {
    const code = recoveryCode();
    await run(sqlFor.code(email, code, now));
    return code;
  }

  it("are 12 digits, and are shown in groups of four", () => {
    const code = recoveryCode();
    expect(code).toMatch(/^\d{12}$/);
    expect(shownCode("123456789012")).toBe("1234 5678 9012");
  });

  it("sign in from a browser that never asked for a code, typed with spaces", async () => {
    const code = await issue();
    const b = browser("203.0.113.1");
    expect((await b.enter(OWNER, shownCode(code))).status).toBe(200);
    expect((await b.who())?.email).toBe(OWNER);
    // Support access does not make the browser a known device.
    expect(await count("known_devices")).toBe(0);
    expect((await browser("203.0.113.2").enter(OWNER, code)).status).toBe(400);
  });

  it("cannot be burned by a stranger's wrong tries, 6 digits or 12", async () => {
    const code = await issue();
    const stranger = browser("198.51.100.1");
    for (let i = 0; i < 12; i++) await stranger.enter(OWNER, "000000");
    for (let i = 0; i < 12; i++) await stranger.enter(OWNER, code === "000000000000" ? "000000000001" : "000000000000");
    expect((await browser("203.0.113.1").enter(OWNER, code)).status).toBe(200);
  });

  it("do not match on their first 6 digits, and an emailed code does not match as a recovery code", async () => {
    const code = await issue();
    const b = browser("203.0.113.1");
    expect((await b.enter(OWNER, code.slice(0, 6))).status).toBe(400);
    // A 6-digit recovery row (from before this change) can no longer be used at all.
    await db
      .prepare(`INSERT INTO sign_in_codes (id, email, code_hash, source, created_at, expires_at) VALUES ('old', ?, ?, 'recovery', ?, ?)`)
      .bind(OWNER, commandHash("old", OWNER, "246810"), T0, T0 + CODE_TTL)
      .run();
    expect((await b.enter(OWNER, "246810")).status).toBe(400);
    expect((await b.enter(OWNER, code)).status).toBe(200);
  });

  it("stop working after 10 minutes", async () => {
    const code = await issue();
    expect((await browser("203.0.113.1").enter(OWNER, code, T0 + CODE_TTL)).status).toBe(400);
  });

  it("are logged only when one was really issued", async () => {
    await issue("nobody@example.com");
    expect(await count("auth_events")).toBe(0);
    await issue();
    expect(await count("auth_events")).toBe(1);
  });
});

describe("other things tried", () => {
  it("signing in as someone else on the same browser ends the earlier session", async () => {
    const b = browser("203.0.113.1");
    await b.signIn(OWNER);
    expect(await count("sessions")).toBe(1);
    await b.signIn(STAFF, T0 + 20 * MIN);
    expect((await b.who())?.email).toBe(STAFF);
    expect(await count("sessions")).toBe(1);
  });

  it("a mistyped old address in the email command signs nobody out and logs nothing", async () => {
    const b = browser("203.0.113.1");
    await b.signIn(STAFF);
    await run(sqlFor.email("typo@example.com", STAFF, T0)).catch(() => {});
    expect((await b.who())?.email).toBe(STAFF);
    expect(await count("known_devices")).toBe(1);
    expect((await db.prepare(`SELECT count(*) AS n FROM auth_events WHERE kind = 'email_changed'`).first<{ n: number }>())!.n).toBe(0);
  });

  it("the email command moves the account, signs it out and forgets its devices", async () => {
    const b = browser("203.0.113.1");
    await b.signIn(STAFF);
    await run(sqlFor.email(STAFF, "moved@example.com", T0));
    expect(await b.who()).toBeNull();
    expect(await count("known_devices")).toBe(0);
    expect((await db.prepare(`SELECT email FROM users WHERE id = 's1'`).first<{ email: string }>())!.email).toBe("moved@example.com");
    expect((await db.prepare(`SELECT email FROM auth_events WHERE kind = 'email_changed'`).first<{ email: string }>())!.email).toBe("moved@example.com");
  });

  it("the sign-in cookie is host-bound, hidden from scripts and short-lived", async () => {
    const r = await browser("203.0.113.1").ask("nobody@example.com");
    expect(r.headers.getSetCookie()[0]).toMatch(/^__Host-sf_signin=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=900$/);
  });

  it("a sign-in cookie made up by a visitor is not taken as it is unless it has the right shape", async () => {
    const b = browser("203.0.113.1");
    b.jar.set("__Host-sf_signin", "x' OR 1=1 --");
    const r = await b.ask(OWNER);
    expect(r.headers.getSetCookie()[0]).toMatch(/^__Host-sf_signin=[\w-]{43};/);
    expect((await db.prepare(`SELECT requester FROM sign_in_codes`).first<{ requester: string }>())!.requester).toMatch(/^[0-9a-f]{64}$/);
  });
});
