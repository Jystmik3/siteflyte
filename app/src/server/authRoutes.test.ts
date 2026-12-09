import { beforeEach, describe, expect, it } from "vitest";
import { handleAuth } from "./authRoutes";
import type { Mail } from "./email";
import { currentUser } from "./session";
import { testDb } from "./testDb";

const T0 = 1_800_000_000_000;
const SITE = "https://demo.example.com";
const OWNER = "owner@example.com";

let db: D1Database;
let sent: Mail[];
let pending: Promise<unknown>[];
let failMail = false;
/** The browser's sign-in and known-device cookies (see `call`). */
let jar: Map<string, string>;

const mailer = async (mail: Mail) => {
  sent.push(mail);
  if (failMail) throw new Error("provider down");
};
const env = () => ({ DB: db, ORG_NAME: "Sky Co" });

beforeEach(async () => {
  db = testDb();
  sent = [];
  pending = [];
  failMail = false;
  jar = new Map();
  await db
    .prepare(`INSERT INTO users (id, email, role, state, enabled, created_by, created_at) VALUES ('o1', ?, 'owner', 'active', 1, 't', ?)`)
    .bind(OWNER, T0)
    .run();
});

type Call = { body?: unknown; headers?: Record<string, string>; method?: string; now?: number; raw?: string };
async function call(path: string, c: Call = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: SITE,
    "sec-fetch-site": "same-origin",
    "cf-connecting-ip": "203.0.113.7",
    ...c.headers,
  };
  // One browser by default: the cookies an answer sets are sent with the next request.
  if (headers.cookie === undefined && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  for (const [k, v] of Object.entries(headers)) if (v === "") delete headers[k];
  const method = c.method ?? "POST";
  const request = new Request(SITE + path, {
    method,
    headers,
    body: method === "POST" ? (c.raw ?? JSON.stringify(c.body ?? {})) : undefined,
  });
  const user = await currentUser(request, env());
  const response = (await handleAuth(request, env(), user, (work) => void pending.push(work), {
    mailer,
    now: c.now ?? T0,
  }))!;
  await Promise.all(pending);
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(";");
    const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    // The session cookie is left out of the jar: tests pass it by hand to say who is asking.
    if (name.endsWith("sf_session")) continue;
    if (value) jar.set(name, value);
    else jar.delete(name);
  }
  return response;
}
const codeIn = (mail: Mail) => mail.text.match(/^\d{6}$/m)![0];
const cookieOf = (r: Response) => (r.headers.getSetCookie()[0] ?? "").split(";")[0];
const count = async (table: string) => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

async function signIn(email = OWNER, ip = "203.0.113.7") {
  sent = [];
  await call("/auth/code", { body: { email }, headers: { "cf-connecting-ip": ip } });
  const r = await call("/auth/verify", { body: { email, code: codeIn(sent[0]) }, headers: { "cf-connecting-ip": ip } });
  return cookieOf(r);
}
const whoIs = (cookie: string) => currentUser(new Request(`${SITE}/`, { headers: { cookie } }), env());

describe("asking for a code", () => {
  it("emails a code to an account and answers ok", async () => {
    const r = await call("/auth/code", { body: { email: " Owner@Example.com " } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(OWNER);
    expect(sent[0].subject).not.toMatch(/\d{6}/);
    expect(sent[0].text).toContain("demo.example.com");
  });

  it("answers exactly the same for an address with no account, and sends nothing", async () => {
    const known = await call("/auth/code", { body: { email: OWNER } });
    const unknown = await call("/auth/code", { body: { email: "nobody@example.com" } });
    expect(unknown.status).toBe(known.status);
    expect(await unknown.text()).toBe(await known.text());
    expect([...unknown.headers]).toEqual([...known.headers]);
    expect(sent).toHaveLength(1);
    expect(await count("sign_in_codes")).toBe(1);
  });

  it("answers before anything is looked up or sent", async () => {
    const request = new Request(`${SITE}/auth/code`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE },
      body: JSON.stringify({ email: OWNER }),
    });
    const later: Promise<unknown>[] = [];
    const r = await handleAuth(request, env(), null, (w) => void later.push(w), { mailer, now: T0 });
    expect(r!.status).toBe(200);
    expect(later).toHaveLength(1);
    await Promise.all(later);
    expect(sent).toHaveLength(1);
  });

  it("limits requests per email with the same answer for accounts and strangers", async () => {
    for (const email of [OWNER, "nobody@example.com"]) {
      const statuses = [];
      for (let i = 0; i < 5; i++)
        statuses.push((await call("/auth/code", { body: { email }, headers: { "cf-connecting-ip": `198.51.100.${i}` } })).status);
      expect(statuses).toEqual([200, 200, 200, 429, 429]);
    }
    expect(sent).toHaveLength(3);
  });

  it("limits requests per network address", async () => {
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await call("/auth/code", { body: { email: `p${i}@example.com` } })).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(10);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it("still answers ok when the email cannot be sent, and logs it without the code", async () => {
    failMail = true;
    const r = await call("/auth/code", { body: { email: OWNER } });
    expect(r.status).toBe(200);
    const events = (await db.prepare(`SELECT * FROM auth_events`).all<Record<string, unknown>>()).results;
    expect(events.map((e) => e.kind)).toEqual(["code_requested", "email_failed"]);
    expect(JSON.stringify(events)).not.toContain(codeIn(sent[0]));
  });

  it("refuses a missing or malformed email", async () => {
    for (const email of [undefined, "", "nope", 5, { a: 1 }, "a@b.com\r\nBcc: x@y.com"])
      expect((await call("/auth/code", { body: { email } })).status).toBe(400);
    expect(sent).toHaveLength(0);
  });
});

describe("entering a code", () => {
  it("sets a host-bound session cookie that signs the person in", async () => {
    await call("/auth/code", { body: { email: OWNER } });
    const r = await call("/auth/verify", { body: { email: OWNER, code: codeIn(sent[0]) } });
    expect(r.status).toBe(200);
    expect(r.headers.getSetCookie()[0]).toMatch(/^__Host-sf_session=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await whoIs(cookieOf(r))).toEqual({ id: "o1", email: OWNER, role: "owner" });
  });

  it("takes a code typed with spaces", async () => {
    await call("/auth/code", { body: { email: OWNER } });
    const code = codeIn(sent[0]);
    const r = await call("/auth/verify", { body: { email: OWNER, code: `${code.slice(0, 3)} ${code.slice(3)}` } });
    expect(r.status).toBe(200);
  });

  it("gives one answer for a wrong code, no code, an unknown address and a used code", async () => {
    await call("/auth/code", { body: { email: OWNER } });
    const code = codeIn(sent[0]);
    const wrong = code === "000000" ? "000001" : "000000";
    const answers = [
      await call("/auth/verify", { body: { email: OWNER, code: wrong } }),
      await call("/auth/verify", { body: { email: OWNER } }),
      await call("/auth/verify", { body: { email: "nobody@example.com", code: wrong } }),
    ];
    expect((await call("/auth/verify", { body: { email: OWNER, code } })).status).toBe(200);
    answers.push(await call("/auth/verify", { body: { email: OWNER, code } }));
    const texts = await Promise.all(answers.map((a) => a.text()));
    expect(new Set(texts).size).toBe(1);
    for (const a of answers) {
      expect(a.status).toBe(400);
      expect(a.headers.get("set-cookie")).toBeNull();
    }
  });

  it("stops guessing from one network address after 30 tries", async () => {
    const statuses = [];
    for (let i = 0; i < 32; i++) statuses.push((await call("/auth/verify", { body: { email: OWNER, code: "000000" } })).status);
    expect(statuses.slice(0, 30).every((s) => s === 400)).toBe(true);
    expect(statuses.slice(30)).toEqual([429, 429]);
  });

  it("cannot be brute-forced by asking for new codes: tries stay capped", async () => {
    // Three codes per 15 minutes, five tries each, from many addresses.
    let tries = 0;
    for (let round = 0; round < 5; round++) {
      const asked = await call("/auth/code", { body: { email: OWNER }, headers: { "cf-connecting-ip": `198.51.100.${round}` } });
      if (asked.status !== 200) continue;
      for (let i = 0; i < 8; i++) {
        await call("/auth/verify", { body: { email: OWNER, code: "999999" }, headers: { "cf-connecting-ip": `192.0.2.${tries % 250}` } });
        tries++;
      }
    }
    const spent = (await db.prepare(`SELECT count(*) AS n FROM auth_events WHERE kind = 'code_failed'`).first<{ n: number }>())!.n;
    expect(spent).toBeLessThanOrEqual(15);
  });
});

describe("requests from other sites", () => {
  it("are refused on every sign-in route", async () => {
    const cookie = await signIn();
    for (const path of ["/auth/code", "/auth/verify", "/auth/sign-out"]) {
      for (const headers of [
        { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        { origin: "https://other.example.com", "sec-fetch-site": "same-site" },
        { origin: "", "sec-fetch-site": "" },
        { origin: "null", "sec-fetch-site": "" },
      ]) {
        const r = await call(path, { body: { email: OWNER, code: "123456", everywhere: true }, headers: { ...headers, cookie } });
        expect(r.status).toBe(403);
      }
    }
    expect(await whoIs(cookie)).not.toBeNull();
  });

  it("only POST with a small JSON body is taken", async () => {
    expect((await call("/auth/code", { method: "GET" })).status).toBe(405);
    expect((await call("/auth/code", { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await call("/auth/code", { raw: JSON.stringify({ email: OWNER, pad: "x".repeat(2000) }) })).status).toBe(413);
    expect((await call("/auth/code", { raw: "{" })).status).toBe(400);
    expect((await call("/auth/code", { raw: "null" })).status).toBe(400);
    expect((await call("/auth/other")).status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("leaves other paths alone", async () => {
    const request = new Request(`${SITE}/authentic`, { method: "POST" });
    expect(await handleAuth(request, env(), null, () => {})).toBeNull();
  });
});

describe("signing out", () => {
  it("ends this session and clears the cookie; other devices stay signed in", async () => {
    const a = await signIn();
    const b = await signIn(OWNER, "203.0.113.8");
    const r = await call("/auth/sign-out", { headers: { cookie: a } });
    expect(r.headers.getSetCookie()[0]).toMatch(/^__Host-sf_session=; .*Max-Age=0$/);
    expect(await whoIs(a)).toBeNull();
    expect(await whoIs(b)).not.toBeNull();
  });

  it("everywhere ends every session of that person only", async () => {
    await db
      .prepare(`INSERT INTO users (id, email, role, state, enabled, created_by, created_at) VALUES ('s1', 'staff@example.com', 'staff', 'active', 1, 't', ?)`)
      .bind(T0)
      .run();
    const a = await signIn();
    const b = await signIn(OWNER, "203.0.113.8");
    const staff = await signIn("staff@example.com", "203.0.113.9");
    await call("/auth/sign-out", { body: { everywhere: true }, headers: { cookie: a } });
    expect(await whoIs(a)).toBeNull();
    expect(await whoIs(b)).toBeNull();
    expect(await whoIs(staff)).not.toBeNull();
  });

  it("does nothing for someone who is not signed in", async () => {
    const a = await signIn();
    const r = await call("/auth/sign-out", { body: { everywhere: true } });
    expect(r.status).toBe(200);
    expect(await whoIs(a)).not.toBeNull();
  });

  it("a cookie made up by a visitor signs nobody in (no session fixation)", async () => {
    const planted = `__Host-sf_session=${"A".repeat(43)}`;
    await call("/auth/code", { body: { email: OWNER }, headers: { cookie: planted } });
    const r = await call("/auth/verify", { body: { email: OWNER, code: codeIn(sent.at(-1)!) }, headers: { cookie: planted } });
    expect(cookieOf(r)).not.toBe(planted);
    expect(await whoIs(planted)).toBeNull();
  });
});
