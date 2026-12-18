// Pausing a copy (WET-54): the command's SQL against the real tables, and what the app answers.
import { beforeEach, describe, expect, it } from "vitest";
import { checkNote, pauseSql } from "../../scripts/pause-lib.mjs";
import { forgetPause, isPaused, PAUSE_CACHE_MS, pausedResponse } from "./pause";
import { testDb } from "./testDb";

const T0 = 1_800_000_000_000;
let db: D1Database;
beforeEach(() => {
  db = testDb();
  forgetPause();
});
const run = (sql: string) => db.exec(sql);
const page = (path = "/") => new Request(`https://acme.siteflyte.app${path}`, { headers: { accept: "text/html" } });

describe("the pause command", () => {
  it("pauses and resumes, and logs both in the sign-in log", async () => {
    expect(await isPaused(db, T0)).toBe(false);
    await run(pauseSql.pause("unpaid invoice 2027-02", T0));
    forgetPause();
    expect(await isPaused(db, T0)).toBe(true);
    expect(await db.prepare("SELECT paused_at, note FROM copy_pause").first()).toEqual({ paused_at: T0, note: "unpaid invoice 2027-02" });
    await run(pauseSql.pause("", T0 + 5)); // pausing again replaces the time and note
    expect((await db.prepare("SELECT COUNT(*) AS n FROM copy_pause").first())?.n).toBe(1);
    await run(pauseSql.resume(T0 + 10));
    forgetPause();
    expect(await isPaused(db, T0 + 10)).toBe(false);
    const log = (await db.prepare("SELECT kind, actor FROM auth_events ORDER BY at").all()).results;
    expect(log).toEqual([
      { kind: "copy_paused", actor: "pause command" },
      { kind: "copy_paused", actor: "pause command" },
      { kind: "copy_resumed", actor: "pause command" },
    ]);
  });

  it("keeps notes to plain characters", () => {
    expect(checkNote("  unpaid invoice #12 (Feb) ")).toBe("unpaid invoice #12 (Feb)");
    expect(checkNote(undefined)).toBe("");
    for (const bad of ["x'; DROP TABLE users; --", 'say "hi"', "a$b", "x".repeat(101), "back`tick"])
      expect(() => checkNote(bad)).toThrow(/--note/);
  });
});

describe("isPaused", () => {
  it("re-reads the table only after the cache time", async () => {
    expect(await isPaused(db, T0)).toBe(false);
    await run(pauseSql.pause("", T0));
    expect(await isPaused(db, T0 + PAUSE_CACHE_MS - 1)).toBe(false);
    expect(await isPaused(db, T0 + PAUSE_CACHE_MS)).toBe(true);
  });

  it("counts a database without the table, or one that fails, as not paused", async () => {
    await run("DROP TABLE copy_pause");
    expect(await isPaused(db, T0)).toBe(false);
    forgetPause();
    const broken = { prepare: () => ({ first: async () => { throw new Error("down"); } }) } as unknown as D1Database;
    expect(await isPaused(broken, T0)).toBe(false);
  });

  it("keeps a paused copy paused when a later read fails", async () => {
    let fail = false;
    const flaky = {
      prepare: () => ({ first: async () => { if (fail) throw new Error("D1 timeout"); return { one: 1 }; } }),
    } as unknown as D1Database;
    expect(await isPaused(flaky, T0)).toBe(true);
    fail = true;
    expect(await isPaused(flaky, T0 + PAUSE_CACHE_MS)).toBe(true);
  });
});

describe("pausedResponse", () => {
  const env = { DB: {} as D1Database, ORG_NAME: "Wet Dog Drones", CONTACT_NAME: "Michael", CONTACT_EMAIL: "a@b.com" };

  it("shows a page that says nothing was deleted and whom to contact", async () => {
    const r = pausedResponse(page("/manage/ABCD"), env);
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await r.text();
    expect(html).toContain("This site is paused");
    expect(html).toContain("This SiteFlyte copy has been paused. Nothing has been deleted.");
    expect(html).toContain("To turn it back on, contact Wet Dog Drones: Michael, a@b.com.");
    expect(html).toContain("Source code");
  });

  it("escapes what the copy's settings hold", async () => {
    const html = await pausedResponse(page(), { ...env, ORG_NAME: "<b>A&B</b>" }).text();
    expect(html).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("answers data, share-link files and form posts with plain text", async () => {
    for (const request of [
      new Request("https://acme.siteflyte.app/s/token/tiles/1.png"),
      new Request("https://acme.siteflyte.app/auth/code", { method: "POST" }),
    ]) {
      const r = pausedResponse(request, env);
      expect(r.status).toBe(503);
      expect(await r.text()).toBe("This SiteFlyte copy is paused.");
    }
  });
});
