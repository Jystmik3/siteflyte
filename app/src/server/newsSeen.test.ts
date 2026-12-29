import { beforeEach, describe, expect, it } from "vitest";
import { latestNews, NEWS, unseenNews, type NewsNote } from "@/news";
import { markNewsSeen, newsSeen } from "./newsSeen";
import { issueCode, verifyCode } from "./signin";
import { testDb } from "./testDb";

const T0 = Date.UTC(2026, 11, 28);
let db: D1Database;
const add = (id: string, state: "active" | "invited") =>
  db
    .prepare(`INSERT INTO users (id, email, role, state, enabled, invite_expires_at, created_by, created_at) VALUES (?, ?, 'staff', ?, 1, ?, 't', ?)`)
    .bind(id, `${id}@example.com`, state, state === "invited" ? T0 + 1000 : null, T0)
    .run();
beforeEach(() => {
  db = testDb();
});

describe("the notes", () => {
  it("have rising ids, a real date and no empty text", () => {
    NEWS.forEach((n, i) => {
      expect(n.id).toBeGreaterThan(NEWS[i - 1]?.id ?? 0);
      expect(new Date(`${n.date}T12:00:00Z`).toISOString().slice(0, 10)).toBe(n.date);
      expect(n.title && n.text).toBeTruthy();
    });
  });

  it("lists every missed note at once, newest first", () => {
    const notes = [1, 2, 3].map((id) => ({ id, date: "2026-12-28", title: "t", text: "x" }) as NewsNote);
    expect(unseenNews(1, notes).map((n) => n.id)).toEqual([3, 2]);
    expect(unseenNews(3, notes)).toEqual([]);
    expect(latestNews([])).toBe(0);
  });
});

describe("who has seen what", () => {
  it("shows an existing person the notes once", async () => {
    await add("old", "active");
    expect(await newsSeen(db, "old")).toBe(0);
    await markNewsSeen(db, "old", latestNews());
    expect(await newsSeen(db, "old")).toBe(latestNews());
  });

  it("never goes backward or past the newest note, and touches nobody else", async () => {
    await add("a", "active");
    await add("b", "active");
    await markNewsSeen(db, "a", 9999);
    expect(await newsSeen(db, "a")).toBe(latestNews());
    await db.prepare(`UPDATE users SET news_seen = 50 WHERE id = 'a'`).run();
    await markNewsSeen(db, "a", 1);
    expect(await newsSeen(db, "a")).toBe(50);
    expect(await newsSeen(db, "b")).toBe(0);
  });

  it("starts a new person with nothing to catch up on; a later sign-in changes nothing", async () => {
    await add("new", "invited");
    await add("first", "active"); // a new copy's owner, made by the account command
    await add("old", "active");
    await db.prepare(`UPDATE users SET last_sign_in_at = 1 WHERE id = 'old'`).run();
    for (const id of ["new", "first", "old"]) {
      const requester = "r".repeat(43);
      const issued = await issueCode(db, `${id}@example.com`, "", T0, { requester });
      expect(await verifyCode(db, `${id}@example.com`, issued!.code, "", T0, { requester })).not.toBeNull();
    }
    expect(await newsSeen(db, "new")).toBe(latestNews());
    expect(await newsSeen(db, "first")).toBe(latestNews());
    expect(await newsSeen(db, "old")).toBe(0);
  });

  it("shows nothing, and breaks nothing, without an account row or the column", async () => {
    expect(await newsSeen(db, "dev:x@example.com")).toBe(latestNews());
    await db.prepare(`ALTER TABLE users DROP COLUMN news_seen`).run();
    expect(await newsSeen(db, "old")).toBe(latestNews());
  });
});
