import { describe, expect, it } from "vitest";
import type { JobView } from "./flights";
import { parseNewJob } from "./flights";
import { flightsHarness } from "./testFlights";

const ORTHO = [{ role: "ortho", name: "site-orthomosaic.tiff", size: 16 }];
const another = (dir: string, extra: Record<string, unknown> = {}) => ({ dir, label: "", another: true, files: ORTHO, ...extra });

describe("more than one flight on a date (WET-96)", () => {
  it("parses a flight key and an 'another' request", () => {
    expect(typeof parseNewJob({ dir: "20261223-02", label: "", files: ORTHO })).toBe("object");
    expect(parseNewJob({ dir: "20261223-01", label: "", files: ORTHO })).toBe("The flight date isn't a real date (yyyymmdd).");
    const job = parseNewJob(another("20261223"));
    expect(typeof job === "object" && job.another).toBe(true);
    // 'another' names a day, never a key, and doesn't go with replace or a mesh by itself.
    expect(parseNewJob(another("20261223-02"))).toBe("This isn't a flight upload.");
    expect(parseNewJob(another("20261223", { replace: true }))).toBe("This isn't a flight upload.");
  });

  it("keeps the first flight of a day under the day itself", async () => {
    const h = await flightsHarness();
    const res = await h.call("POST", "jobs", another("20261223"));
    expect(res.status).toBe(201);
    expect(((await res.json()) as JobView).dir).toBe("20261223");
  });

  it("files more flights on that day as -02, -03 … instead of replacing", async () => {
    const h = await flightsHarness();
    await h.r2.files.put(`sites/${h.code}/20261223/flight.json`, JSON.stringify({ dir: "20261223", date: "2026-12-23" }));
    // Without 'another' or 'replace' the live flight is still protected.
    const plain = await h.call("POST", "jobs", { dir: "20261223", label: "", files: ORTHO });
    expect(plain.status).toBe(409);
    expect(await plain.text()).toMatch(/add this one as another flight/);

    const second = await h.call("POST", "jobs", another("20261223"));
    expect(second.status).toBe(201);
    expect(((await second.json()) as JobView).dir).toBe("20261223-02");
    // The -02 upload is still running: the next one takes -03, and both can run at once.
    const third = await h.call("POST", "jobs", another("20261223"));
    expect(((await third.json()) as JobView).dir).toBe("20261223-03");
    // Another day is untouched.
    const other = await h.call("POST", "jobs", another("20261224"));
    expect(((await other.json()) as JobView).dir).toBe("20261224");
  });

  it("never reuses the key of a flight in the trash", async () => {
    const h = await flightsHarness();
    await h.db
      .prepare(`INSERT INTO deleted_flights (id, site_code, dir, deleted_by, flight_json, deleted_at, purge_after) VALUES ('t1', 'DEMO', '20261223', 'owner@example.com', '{}', '2026-12-23 10:00:00', '2027-01-22 10:00:00')`)
      .run();
    const res = await h.call("POST", "jobs", another("20261223"));
    expect(((await res.json()) as JobView).dir).toBe("20261223-02");
  });

  it("replaces or adds a mesh to one particular flight of the day by its key", async () => {
    const h = await flightsHarness();
    await h.r2.files.put(`sites/${h.code}/20261223-02/flight.json`, JSON.stringify({ dir: "20261223-02" }));
    const res = await h.call("POST", "jobs", { dir: "20261223-02", label: "", replace: true, files: ORTHO });
    expect(res.status).toBe(201);
    expect(((await res.json()) as JobView).dir).toBe("20261223-02");
  });

  it("refuses a later flight's key the server didn't pick", async () => {
    const h = await flightsHarness();
    const res = await h.call("POST", "jobs", { dir: "20261223-50", label: "", files: ORTHO });
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/isn't there any more/);
  });
});
