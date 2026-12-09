// The account command (scripts/account.mjs) writes to the database from outside the app. These
// tests run its SQL against the real tables and sign in through the app's own code.
import { beforeEach, describe, expect, it } from "vitest";
import { codeHash as commandHash, newCode, normalizeEmail as commandEmail, sqlFor } from "../../scripts/account-lib.mjs";
import { listEvents } from "./accounts";
import { codeHash, issueCode, normalizeEmail, sessionUser, verifyCode } from "./signin";
import { testDb } from "./testDb";

const T0 = 1_800_000_000_000;
const OWNER = "owner@example.com";
let db: D1Database;
beforeEach(() => {
  db = testDb();
});
const run = (plan: { sql: string }) => db.exec(plan.sql);
const users = async () => (await db.prepare(`SELECT email, role, state, enabled FROM users ORDER BY email`).all()).results;

describe("the account command", () => {
  it("hashes codes and checks emails exactly as the app does", async () => {
    expect(commandHash("id", OWNER, "012345")).toBe(await codeHash("id", OWNER, "012345"));
    for (const input of [" Owner@Example.com ", "a@b", "x'; DROP TABLE users; --@example.com", "a@b.com'--", 7])
      expect(commandEmail(input)).toBe(normalizeEmail(input));
    for (let i = 0; i < 100; i++) expect(newCode()).toMatch(/^\d{12}$/);
  });

  it("creates the first owner, who can then sign in by emailed code", async () => {
    expect(await issueCode(db, OWNER, "", T0, { requester: "b1" })).toBeNull(); // a copy with no owner refuses everyone
    await run(sqlFor.owner(OWNER, T0));
    expect(await users()).toEqual([{ email: OWNER, role: "owner", state: "active", enabled: 1 }]);
    const { code } = (await issueCode(db, OWNER, "", T0, { requester: "b1" }))!;
    expect((await verifyCode(db, OWNER, code, "", T0, { requester: "b1" }))?.user.role).toBe("owner");
    expect((await listEvents(db)).at(-1)).toMatchObject({ kind: "owner_created", actor: "account command" });
  });

  it("makes an existing, switched-off staff account an active owner, keeping its id", async () => {
    await db
      .prepare(`INSERT INTO users (id, email, role, state, enabled, created_by, created_at) VALUES ('keep', ?, 'staff', 'invited', 0, 't', ?)`)
      .bind(OWNER, T0)
      .run();
    await run(sqlFor.owner(OWNER, T0));
    expect(await db.prepare(`SELECT id, role, state, enabled FROM users`).first()).toEqual({
      id: "keep",
      role: "owner",
      state: "active",
      enabled: 1,
    });
  });

  it("issues a one-time code that signs in once and shows in the log as recovery", async () => {
    await run(sqlFor.owner(OWNER, T0));
    const plan = sqlFor.code(OWNER, "135790246810", T0);
    expect(plan.sql).not.toContain("135790246810");
    await run(plan);
    const result = await verifyCode(db, OWNER, "135790246810", "", T0 + 1, { requester: "b1" });
    expect(await sessionUser(db, result!.token, T0 + 2)).not.toBeNull();
    expect(await verifyCode(db, OWNER, "135790246810", "", T0 + 3, { requester: "b1" })).toBeNull();
    const kinds = (await listEvents(db)).map((e) => e.kind);
    expect(kinds).toContain("recovery_code_issued");
    expect(kinds).toContain("recovery_sign_in");
  });

  it("issues nothing usable for an address with no account, or a switched-off one", async () => {
    await run(sqlFor.code("nobody@example.com", "135790246810", T0));
    expect((await db.prepare(`SELECT count(*) AS n FROM sign_in_codes`).first<{ n: number }>())!.n).toBe(0);
    expect(await verifyCode(db, "nobody@example.com", "135790246810", "", T0, { requester: "b1" })).toBeNull();
    await db
      .prepare(`INSERT INTO users (id, email, role, state, invite_expires_at, enabled, created_by, created_at) VALUES ('late', 'late@example.com', 'staff', 'invited', ?, 1, 't', ?)`)
      .bind(T0 - 1, T0)
      .run();
    await run(sqlFor.code("late@example.com", "135790246810", T0));
    expect((await db.prepare(`SELECT count(*) AS n FROM sign_in_codes`).first<{ n: number }>())!.n).toBe(0);
  });

  it("changes an email address and signs that account out", async () => {
    await run(sqlFor.owner(OWNER, T0));
    const { code } = (await issueCode(db, OWNER, "", T0, { requester: "b1" }))!;
    const { token } = (await verifyCode(db, OWNER, code, "", T0, { requester: "b1" }))!;
    await run(sqlFor.email(OWNER, "new@example.com", T0));
    expect(await sessionUser(db, token, T0 + 1)).toBeNull();
    expect(await issueCode(db, OWNER, "", T0 + 1, { requester: "b1" })).toBeNull();
    expect(await issueCode(db, "new@example.com", "", T0 + 1, { requester: "b1" })).not.toBeNull();
  });
});
