import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAIM_PATH, converterReplyError, handleConverterClaim } from "./converter";
import { CONVERTER_PROTOCOL } from "./version";
import { sign } from "./signing";
import { flightsHarness } from "./testFlights";

describe("converterReplyError", () => {
  it("names a key mismatch on 401", () => {
    expect(converterReplyError(401)).toBe(
      "The converter refused the request: the CONVERTER_KEY set on the portal and on the converter don't match.",
    );
  });

  it("keeps the unreachable message for other replies", () => {
    for (const status of [400, 404, 500, 502, 503])
      expect(converterReplyError(status)).toBe(
        "The converter couldn't be reached. Retry in a few minutes.",
      );
  });
});

describe("converterBase", () => {
  it("takes an https address and drops a trailing slash", async () => {
    const { converterBase } = await import("./converter");
    expect(converterBase("https://converter.example.com/")).toBe("https://converter.example.com");
    expect(converterBase(" https://converter.example.com ")).toBe("https://converter.example.com");
  });
  it("is null when unset, not https, or not an address", async () => {
    const { converterBase } = await import("./converter");
    for (const v of [undefined, "", "  ", "http://converter.example.com", "converter", "javascript:alert(1)"])
      expect(converterBase(v)).toBeNull();
  });
});

// ---------- the claim as the gate, and what a start does when the converter doesn't answer

const JOB = "abcdefghijklmnopqrstuvwxyz";
const DIR = "20261117";
const H = { code: "EPSG:6342", name: "NAD83(2011) / UTM zone 13N", wkt: "PROJCS[UTM]", proj4: "+proj=utm +zone=13", unit: "m" };
const V = { datum: "EPSG:5703", name: "NAVD88 height", unit: "m" };

async function converting() {
  const h = await flightsHarness();
  await h.db
    .prepare(
      `INSERT INTO flight_jobs (id, site_code, dir, files, created_by, state, attempt, started_at)
       VALUES (?, 'DEMO', ?, ?, 't', 'converting', 2, ?)`,
    )
    .bind(JOB, DIR, JSON.stringify([{ role: "ortho", name: "o.tiff", size: 5, key: "k", uploadId: null, done: true }]), new Date().toISOString())
    .run();
  const claim = async (over: Record<string, unknown> = {}) => {
    const body = JSON.stringify({ jobId: JOB, attempt: 2, site: "demo", horizontal: H, vertical: V, grid: [1, 2, 3, 4], ...over });
    const time = Math.floor(Date.now() / 1000);
    return handleConverterClaim(
      new Request(`https://portal.test${CLAIM_PATH}`, {
        method: "POST",
        headers: { "x-wdd-time": String(time), "x-wdd-sig": await sign("k", time, "POST", CLAIM_PATH, body) },
        body,
      }),
      h.env,
    );
  };
  const gate = (over: Record<string, unknown> = {}) => claim({ horizontal: null, vertical: null, grid: null, ...over });
  const site = () => h.db.prepare(`SELECT * FROM sites WHERE code = 'DEMO'`).first<Record<string, unknown>>();
  const sql = (q: string, ...args: (string | number | null)[]) => h.db.prepare(q).bind(...args).run();
  return { ...h, claim, gate, site, sql };
}

describe("the converter's claim is the gate", () => {
  it("passes for the converting job's current attempt and sets the site's system once", async () => {
    const { claim, site } = await converting();
    const res = await claim();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ horizontal: H, vertical: V, grid: [1, 2, 3, 4] });
    expect((await site())!.crs_code).toBe("EPSG:6342");
  });

  it("the claim before each publish (heights and grid null) passes and writes nothing", async () => {
    const { claim, site } = await converting();
    await claim();
    const before = await site();
    const res = await claim({ vertical: null, grid: null });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ horizontal: H, vertical: V, grid: [1, 2, 3, 4] });
    expect(await site()).toEqual(before);
  });

  it("is refused when the job is gone, not converting, or on another attempt", async () => {
    const { claim, sql } = await converting();
    expect((await claim({ attempt: 1 })).status).toBe(409); // a retry took its place
    expect((await claim({ attempt: 3 })).status).toBe(409);
    for (const state of ["failed", "done", "canceled", "uploading"]) {
      await sql(`UPDATE flight_jobs SET state = ? WHERE id = ?`, state, JOB);
      const res = await claim();
      expect(res.status).toBe(409);
      expect(res.headers.get("content-type")).toBe("text/plain");
      expect(await res.text()).toBe("No such conversion running");
    }
    await sql(`DELETE FROM flight_jobs WHERE id = ?`, JOB);
    expect((await claim()).status).toBe(409);
  });

  it("is refused once a retry bumped the attempt, and passes for the new attempt", async () => {
    const { claim, sql } = await converting();
    await sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = ?`, JOB);
    await sql(`UPDATE flight_jobs SET state = 'converting', attempt = attempt + 1 WHERE id = ?`, JOB);
    expect((await claim({ attempt: 2 })).status).toBe(409);
    expect((await claim({ attempt: 3 })).status).toBe(200);
  });

  it("is refused on a closed site", async () => {
    const { claim, sql, site } = await converting();
    await sql(`UPDATE sites SET closed_at = '2026-12-10 23:05:00' WHERE code = 'DEMO'`);
    const res = await claim();
    expect(res.status).toBe(409);
    expect(await res.text()).toBe("This site is closed.");
    expect((await site())!.crs_code).toBeNull();
  });

  const trash = `INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after, restored_at, purged_at)
    VALUES (?, 'DEMO', ?, '{}', 't', ?, '2099-01-01 00:00:00', ?, ?)`;
  const later = "2099-01-01 00:00:00";
  const earlier = "2020-01-01 00:00:00";

  it("is refused when the date's flight is in the trash, or was deleted since the attempt started", async () => {
    const { claim, sql } = await converting();
    await sql(trash, "t1", DIR, earlier, null, null); // in the trash
    expect(await (await claim()).text()).toBe("This flight was deleted after the conversion started.");
    await sql(`DELETE FROM deleted_flights`);
    await sql(trash, "t2", DIR, later, null, later); // deleted and purged after the start
    expect((await claim()).status).toBe(409);
  });

  it("passes when the deleted flight was restored, was purged before the start, or is another date's", async () => {
    const { claim, sql } = await converting();
    await sql(trash, "t1", DIR, later, later, null); // restored
    await sql(trash, "t2", DIR, earlier, null, earlier); // an old flight, long purged
    await sql(trash, "t3", "20261201", later, null, null); // another date
    expect((await claim()).status).toBe(200);
  });

  it("needs a valid signature", async () => {
    const { env } = await converting();
    const res = await handleConverterClaim(
      new Request(`https://portal.test${CLAIM_PATH}`, { method: "POST", headers: { "x-wdd-time": "1", "x-wdd-sig": "00" }, body: "{}" }),
      env,
    );
    expect(res.status).toBe(401);
  });
});

describe("a claim that sends no system (gate only)", () => {
  it("passes on a healthy job and never sets a system on a site that has none", async () => {
    const { gate, site } = await converting();
    const before = await site();
    const res = await gate();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ horizontal: null, vertical: null, grid: null });
    const after = await site();
    expect(after).toEqual(before);
    for (const c of ["crs_code", "crs_name", "crs_wkt", "crs_proj4", "crs_unit", "v_datum", "v_name", "v_unit", "dsm_grid"])
      expect(after![c]).toBeNull();
  });

  it("answers with the stored system when the site has one, changing nothing", async () => {
    const { gate, claim, site } = await converting();
    await claim();
    const before = await site();
    const res = await gate();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ horizontal: H, vertical: V, grid: [1, 2, 3, 4] });
    expect(await site()).toEqual(before);
  });

  it("is refused like any claim: closed site, wrong attempt, job not converting, flight deleted", async () => {
    const closed = await converting();
    await closed.sql(`UPDATE sites SET closed_at = '2026-12-10 23:05:00' WHERE code = 'DEMO'`);
    expect((await closed.gate()).status).toBe(409);

    const attempt = await converting();
    expect((await attempt.gate({ attempt: 1 })).status).toBe(409);

    const failed = await converting();
    await failed.sql(`UPDATE flight_jobs SET state = 'failed' WHERE id = ?`, JOB);
    expect((await failed.gate()).status).toBe(409);

    const deleted = await converting();
    await deleted.sql(
      `INSERT INTO deleted_flights (id, site_code, dir, flight_json, deleted_by, deleted_at, purge_after) VALUES ('t', 'DEMO', ?, '{}', 't', '2026-12-12 00:00:00', '2099-01-01 00:00:00')`,
      DIR,
    );
    const res = await deleted.gate();
    expect(res.status).toBe(409);
    expect(await res.text()).toBe("This flight was deleted after the conversion started.");
  });

  it("is a bad request with heights or a grid but no horizontal system", async () => {
    const { gate, site } = await converting();
    expect((await gate({ vertical: V })).status).toBe(400);
    expect((await gate({ grid: [1, 2, 3, 4] })).status).toBe(400);
    expect((await site())!.v_datum).toBeNull();
  });
});

describe("starting a conversion", () => {
  async function ready() {
    const h = await flightsHarness();
    await h.db
      .prepare(`INSERT INTO flight_jobs (id, site_code, dir, files, created_by) VALUES (?, 'DEMO', ?, ?, 't')`)
      .bind(JOB, DIR, JSON.stringify([{ role: "ortho", name: "o.tiff", size: 5, key: "k", uploadId: null, done: true }]))
      .run();
    const start = (path = "start") => h.call("POST", `jobs/${JOB}/${path}`);
    return { ...h, start };
  }
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the job converting when the converter doesn't answer: it may have taken the job", async () => {
    const { start, row } = await ready();
    vi.stubGlobal("fetch", async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await start();
    expect(res.status).toBe(200);
    expect((await row(JOB))!).toMatchObject({ state: "converting", attempt: 1, error: null });
    // No Retry is offered meanwhile, so no second attempt can race the first.
    expect((await start("retry")).status).toBe(409);
  });

  it("fails the job at once when the converter answers and refuses", async () => {
    const { start, row } = await ready();
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    await start();
    expect((await row(JOB))!).toMatchObject({ state: "failed", attempt: 1, error: "The converter couldn't be reached. Retry in a few minutes." });
  });

  it("a retry makes every earlier attempt's claim fail", async () => {
    const { start, row } = await ready();
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    await start();
    vi.stubGlobal("fetch", async () => Response.json({ started: "started", protocol: CONVERTER_PROTOCOL }, { status: 202 }));
    expect((await start("retry")).status).toBe(200);
    expect((await row(JOB))!).toMatchObject({ state: "converting", attempt: 2 });
  });

  it("never starts on a closed site", async () => {
    const { start, db, row } = await ready();
    await db.prepare(`UPDATE sites SET closed_at = '2026-12-10 23:05:00' WHERE code = 'DEMO'`).run();
    vi.stubGlobal("fetch", async () => Response.json({ started: "started", protocol: CONVERTER_PROTOCOL }, { status: 202 }));
    expect((await start()).status).toBe(409);
    expect((await row(JOB))!.state).toBe("uploading");
  });
});
