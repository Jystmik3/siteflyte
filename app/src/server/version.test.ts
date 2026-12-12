import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testDb } from "./testDb";
import { flightsHarness } from "./testFlights";
import {
  CONVERTER_OLDER,
  CONVERTER_PROTOCOL,
  handleHealth,
  PORTAL_OLDER,
  PROTOCOL_HEADER,
  protocolProblem,
} from "./version";

describe("CONVERTER_PROTOCOL", () => {
  it("is the same number and header on the converter's side", () => {
    const theirs = readFileSync("../converter/worker/src/version.ts", "utf8");
    expect(/export const CONVERTER_PROTOCOL = (\d+);/.exec(theirs)?.[1]).toBe(
      String(CONVERTER_PROTOCOL),
    );
    expect(theirs).toContain(`PROTOCOL_HEADER = "${PROTOCOL_HEADER}"`);
  });
});

describe("protocolProblem", () => {
  const json = (v: unknown) => JSON.stringify(v);

  it("is null when the converter took the job on the same protocol", () => {
    expect(
      protocolProblem(
        202,
        json({
          job: "x-1",
          started: "started",
          protocol: CONVERTER_PROTOCOL,
          revision: "abc",
        }),
      ),
    ).toBeNull();
  });

  it("calls a converter that took the job without naming a protocol older (it predates the check)", () => {
    expect(protocolProblem(202, json({ job: "x-1", started: "started" }))).toBe(
      CONVERTER_OLDER,
    );
    expect(protocolProblem(202, "")).toBe(CONVERTER_OLDER);
  });

  it("names the side that is behind when the converter refuses on protocol", () => {
    const refusal = (protocol: number) =>
      json({ error: "protocol", message: "…", protocol, revision: "abc" });
    expect(protocolProblem(409, refusal(CONVERTER_PROTOCOL - 1))).toBe(
      CONVERTER_OLDER,
    );
    expect(protocolProblem(409, refusal(CONVERTER_PROTOCOL + 1))).toBe(
      PORTAL_OLDER,
    );
  });

  it("leaves every other answer to converterReplyError", () => {
    expect(protocolProblem(401, "Unauthorized")).toBeNull();
    expect(protocolProblem(409, "Conflict")).toBeNull();
    expect(protocolProblem(503, json({ protocol: 1 }))).toBeNull();
  });
});

describe("handleHealth", () => {
  it("answers ok with the revision, the protocol and the newest migration applied", async () => {
    const db = testDb();
    await db.exec(
      "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)",
    );
    await db.exec(
      "INSERT INTO d1_migrations (name) VALUES ('0000_first.sql'), ('0015_job_activity.sql')",
    );
    const res = await handleHealth({ DB: db, SITEFLYTE_REVISION: "0123abc" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      revision: "0123abc",
      protocol: CONVERTER_PROTOCOL,
      migrations: "0015_job_activity.sql",
    });
  });

  it("still answers when the revision isn't set and the migrations table can't be read", async () => {
    const res = await handleHealth({ DB: testDb() });
    expect(await res.json()).toEqual({
      ok: true,
      revision: "unknown",
      protocol: CONVERTER_PROTOCOL,
      migrations: null,
    });
  });
});

describe("starting a conversion across versions", () => {
  const JOB = "abcdefghijklmnopqrstuvwxyz";
  async function ready() {
    const h = await flightsHarness();
    await h.db
      .prepare(
        `INSERT INTO flight_jobs (id, site_code, dir, files, created_by) VALUES (?, 'DEMO', '20261117', ?, 't')`,
      )
      .bind(
        JOB,
        JSON.stringify([
          {
            role: "ortho",
            name: "o.tiff",
            size: 5,
            key: "k",
            uploadId: null,
            done: true,
          },
        ]),
      )
      .run();
    return { ...h, start: () => h.call("POST", `jobs/${JOB}/start`) };
  }
  afterEach(() => vi.unstubAllGlobals());

  it("sends the portal's protocol with the job", async () => {
    const { start, row } = await ready();
    const sent: Headers[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers));
      return Response.json(
        { started: "started", protocol: CONVERTER_PROTOCOL },
        { status: 202 },
      );
    });
    await start();
    expect(sent[0].get(PROTOCOL_HEADER)).toBe(String(CONVERTER_PROTOCOL));
    expect((await row(JOB))!.state).toBe("converting");
  });

  it("fails the job with a clear message when an older converter takes it without a protocol", async () => {
    const { start, row } = await ready();
    vi.stubGlobal("fetch", async () =>
      Response.json({ job: `${JOB}-1`, started: "started" }, { status: 202 }),
    );
    await start();
    expect((await row(JOB))!).toMatchObject({
      state: "failed",
      error: CONVERTER_OLDER,
    });
  });

  it("fails the job with the converter's refusal on protocol", async () => {
    const { start, row } = await ready();
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: "protocol", protocol: CONVERTER_PROTOCOL + 1, revision: "x" },
        { status: 409 },
      ),
    );
    await start();
    expect((await row(JOB))!).toMatchObject({
      state: "failed",
      error: PORTAL_OLDER,
    });
  });
});
