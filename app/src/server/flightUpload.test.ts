import { describe, expect, it } from "vitest";
import type { JobView } from "./flights";
import { flightsHarness, tiffBytes } from "./testFlights";

describe("finishing a file (completeFile)", () => {
  async function uploaded() {
    const h = await flightsHarness();
    const job = await h.newJob();
    const part = await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, tiffBytes(16));
    expect(part.status).toBe(200);
    return { ...h, job, complete: () => h.call("POST", `jobs/${job.id}/files/0/complete`) };
  }

  it("records the file as done", async () => {
    const { complete, r2 } = await uploaded();
    const res = await complete();
    expect(res.status).toBe(200);
    expect(((await res.json()) as JobView).files[0].done).toBe(true);
    expect(r2.calls.complete).toBe(1);
  });

  it("finishes on a retry after the database write failed (R2 already completed the upload)", async () => {
    const { complete, job, r2, row } = await uploaded();
    // R2 finished the upload, but the database never recorded it: the state after a failed
    // write or a lost reply.
    const before = await row(job.id);
    const files = JSON.parse(String(before!.files));
    await r2.files.resumeMultipartUpload(files[0].key, files[0].uploadId).complete([{ partNumber: 1, etag: "x" }]);
    expect(r2.uploads.size).toBe(0);

    const res = await complete(); // complete() throws here: the upload no longer exists
    expect(res.status).toBe(200);
    expect(((await res.json()) as JobView).files[0].done).toBe(true);
    const again = await complete();
    expect(again.status).toBe(200);
    expect(JSON.parse(String((await row(job.id))!.files))[0].done).toBe(true);
  });

  it("gives both of two requests at once success", async () => {
    const { complete, job, r2, row } = await uploaded();
    const [a, b] = await Promise.all([complete(), complete()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(r2.calls.complete).toBe(2); // the second complete() threw: the upload was gone
    expect(JSON.parse(String((await row(job.id))!.files))[0].done).toBe(true);
  });

  it("answers success for a done file even after the conversion started", async () => {
    const { complete, db, job } = await uploaded();
    await complete();
    await db.prepare(`UPDATE flight_jobs SET state = 'converting', attempt = 1 WHERE id = ?`).bind(job.id).run();
    expect((await complete()).status).toBe(200);
  });

  it("starts the file over when the upload is lost and no finished file is there", async () => {
    const { complete, job, r2, row, call } = await uploaded();
    r2.uploads.clear(); // R2 drops unfinished uploads after a while
    const res = await complete();
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Upload it again");
    const file = JSON.parse(String((await row(job.id))!.files))[0];
    expect(file.uploadId).toBeNull();
    expect(((await (await call("GET", `jobs/${job.id}`)).json()) as JobView).partsDone).toEqual({});
    // The same file goes up again and finishes.
    expect((await call("PUT", `jobs/${job.id}/files/0/parts/1`, tiffBytes(16))).status).toBe(200);
    expect((await complete()).status).toBe(200);
  });

  it("lets the browser try again when R2 fails for another reason", async () => {
    const { complete, r2 } = await uploaded();
    r2.fail.complete = 1;
    await expect(complete()).rejects.toThrow("complete failed");
    expect((await complete()).status).toBe(200);
  });

  it("still refuses a finished file of the wrong kind", async () => {
    const h = await flightsHarness();
    const job = await h.newJob();
    await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, new Uint8Array(16).fill(1));
    const res = await h.call("POST", `jobs/${job.id}/files/0/complete`);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("isn't a GeoTIFF");
    expect(h.r2.keys()).toEqual([]);
  });
});
