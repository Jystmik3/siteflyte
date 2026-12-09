import { beforeEach, describe, expect, it } from "vitest";
import { isOwner } from "./access";
import { changeProblem, invite, listAccounts, listEvents, remove, renewInvite, setEnabled, setRole, signOutEverywhere } from "./accounts";
import type { AppUser } from "./session";
import { INVITE_TTL, issueCode, sessionUser, verifyCode } from "./signin";
import { testDb } from "./testDb";

const T0 = 1_800_000_000_000;
let db: D1Database;
let owner: AppUser;

async function signIn(email: string, now = T0) {
  const issued = await issueCode(db, email, "", now, { requester: "b1" });
  return (await verifyCode(db, email, issued!.code, "", now, { requester: "b1" }))!;
}

beforeEach(async () => {
  db = testDb();
  await db
    .prepare(`INSERT INTO users (id, email, role, state, enabled, created_by, created_at) VALUES ('o1', 'owner@example.com', 'owner', 'active', 1, 't', ?)`)
    .bind(T0)
    .run();
  owner = { id: "o1", email: "owner@example.com", role: "owner" };
});

const staffInput = { email: "staff@example.com", name: "Sam", role: "staff" as const };

describe("inviting", () => {
  it("adds a person who becomes active at their first sign-in", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    expect(account).toMatchObject({ email: "staff@example.com", role: "staff", status: "invited", inviteExpiresAt: T0 + INVITE_TTL });
    const { user } = await signIn("staff@example.com", T0 + 1000);
    expect(user.role).toBe("staff");
    expect(isOwner(user)).toBe(false);
    expect((await listAccounts(db, T0 + 2000)).find((a) => a.id === account.id)?.status).toBe("active");
  });

  it("refuses an address that already has an account", async () => {
    await invite(db, owner, staffInput, "", T0);
    await expect(invite(db, owner, staffInput, "", T0)).rejects.toThrow(/already has an account/);
    await expect(invite(db, owner, { ...staffInput, email: owner.email }, "", T0)).rejects.toThrow(/already/);
  });

  it("shows a run-out invite as expired and lets the owner renew it", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    const later = T0 + INVITE_TTL + 1;
    expect((await listAccounts(db, later)).find((a) => a.id === account.id)?.status).toBe("expired");
    expect(await issueCode(db, staffInput.email, "", later, { requester: "b1" })).toBeNull();
    await renewInvite(db, owner, account.id, "", later);
    expect(await issueCode(db, staffInput.email, "", later, { requester: "b1" })).not.toBeNull();
  });

  it("cannot be renewed once used", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    await signIn(staffInput.email);
    await expect(renewInvite(db, owner, account.id, "", T0)).rejects.toThrow(/already signed in/);
  });
});

describe("changing accounts", () => {
  it("switching off signs the person out at once and blocks new codes; on restores sign-in only", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    const { token } = await signIn(staffInput.email);
    await setEnabled(db, owner, account.id, false, "", T0 + 1);
    expect(await sessionUser(db, token, T0 + 2)).toBeNull();
    expect(await issueCode(db, staffInput.email, "", T0 + 2, { requester: "b1" })).toBeNull();
    await setEnabled(db, owner, account.id, true, "", T0 + 3);
    expect(await sessionUser(db, token, T0 + 4)).toBeNull(); // the old session stays gone
    expect(await issueCode(db, staffInput.email, "", T0 + 4, { requester: "b1" })).not.toBeNull();
  });

  it("removing ends the sessions and the account", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    const { token } = await signIn(staffInput.email);
    await remove(db, owner, account.id, "", T0 + 1);
    expect(await sessionUser(db, token, T0 + 2)).toBeNull();
    expect(await issueCode(db, staffInput.email, "", T0 + 2, { requester: "b1" })).toBeNull();
    expect((await listAccounts(db, T0)).map((a) => a.email)).toEqual([owner.email]);
  });

  it("sign out everywhere ends every session; the person can sign in again", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    const a = await signIn(staffInput.email);
    const b = await signIn(staffInput.email, T0 + 1);
    await signOutEverywhere(db, owner, account.id, "", T0 + 2);
    expect(await sessionUser(db, a.token, T0 + 3)).toBeNull();
    expect(await sessionUser(db, b.token, T0 + 3)).toBeNull();
    expect(await issueCode(db, staffInput.email, "", T0 + 3, { requester: "b1" })).not.toBeNull();
  });

  it("a level change applies on the person's next request", async () => {
    const account = await invite(db, owner, staffInput, "", T0);
    const { token } = await signIn(staffInput.email);
    await setRole(db, owner, account.id, "owner", "", T0 + 1);
    expect((await sessionUser(db, token, T0 + 2))?.role).toBe("owner");
    await setRole(db, owner, account.id, "staff", "", T0 + 3);
    expect((await sessionUser(db, token, T0 + 4))?.role).toBe("staff");
  });

  it("an owner cannot switch off, remove or lower their own account", async () => {
    await expect(setEnabled(db, owner, owner.id, false, "", T0)).rejects.toThrow(/your own/);
    await expect(remove(db, owner, owner.id, "", T0)).rejects.toThrow(/your own/);
    await expect(setRole(db, owner, owner.id, "staff", "", T0)).rejects.toThrow(/your own/);
    expect(changeProblem(owner, { id: "other" }, "remove")).toBeNull();
    expect((await listAccounts(db, T0))[0]).toMatchObject({ role: "owner", status: "active" });
  });

  it("the database refuses to take away the last working owner, whoever asks", async () => {
    // As if a second owner's request raced this one: the actor is not the target.
    const other = { id: "ghost", email: "ghost@example.com", role: "owner" as const };
    await expect(setRole(db, other, owner.id, "staff", "", T0)).rejects.toThrow(/at least one owner/);
    await expect(setEnabled(db, other, owner.id, false, "", T0)).rejects.toThrow(/at least one owner/);
    await expect(remove(db, other, owner.id, "", T0)).rejects.toThrow(/at least one owner/);
    // With a second working owner it is allowed; an invited owner does not count as one.
    const second = await invite(db, owner, { email: "two@example.com", name: "", role: "owner" }, "", T0);
    await expect(remove(db, other, owner.id, "", T0)).rejects.toThrow(/at least one owner/);
    await signIn("two@example.com");
    await setRole(db, other, owner.id, "staff", "", T0);
    await expect(setRole(db, other, second.id, "staff", "", T0)).rejects.toThrow(/at least one owner/);
    // An invited owner can always be removed.
    const third = await invite(db, owner, { email: "three@example.com", name: "", role: "owner" }, "", T0);
    await remove(db, other, third.id, "", T0);
  });

  it("fails plainly for an account that is gone", async () => {
    await expect(setEnabled(db, owner, "nope", false, "", T0)).rejects.toThrow(/no longer exists/);
  });

  it("writes each change to the log with who did it", async () => {
    const account = await invite(db, owner, staffInput, "US 203.0.113.x", T0);
    await setRole(db, owner, account.id, "owner", "", T0 + 1);
    await setEnabled(db, owner, account.id, false, "", T0 + 2);
    await remove(db, owner, account.id, "", T0 + 3);
    const log = await listEvents(db);
    expect(log.map((e) => e.kind)).toEqual(["account_removed", "account_off", "level_changed", "invite_sent"]);
    expect(log.every((e) => e.actor === owner.email && e.email === staffInput.email)).toBe(true);
    expect(log.at(-1)?.origin).toBe("US 203.0.113.x");
  });
});
