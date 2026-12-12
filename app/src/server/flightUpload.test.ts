import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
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

// Node has neither of the Workers runtime's two stream helpers the part check uses.
beforeAll(() => {
  class TestDigestStream extends WritableStream<Uint8Array> {
    digest: Promise<ArrayBuffer>;
    constructor() {
      const hash = createHash("sha256");
      let done!: (v: ArrayBuffer) => void;
      super({
        write: (chunk) => void hash.update(chunk),
        close: () => done(new Uint8Array(hash.digest()).buffer),
      });
      this.digest = new Promise((resolve) => (done = resolve));
    }
  }
  Object.assign(crypto, { DigestStream: TestDigestStream });
  class TestFixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
    constructor(_length: number) {
      super();
    }
  }
  Object.assign(globalThis, { FixedLengthStream: TestFixedLengthStream });
});

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const PRINT = "a".repeat(64);
const OTHER = "b".repeat(64);

describe("resuming an upload with a file that changed (fingerprints)", () => {
  async function started() {
    const h = await flightsHarness();
    // Two parts: 50 MiB and 4 bytes.
    const size = 50 * 1024 * 1024 + 4;
    const job = await h.newJob("20261117", size, { fingerprint: PRINT });
    const part1 = tiffBytes(50 * 1024 * 1024);
    const part = (n: number, bytes: Uint8Array, headers: Record<string, string>) =>
      h.call("PUT", `jobs/${job.id}/files/0/parts/${n}`, bytes, headers);
    expect((await part(1, part1, { "x-file-fingerprint": PRINT })).status).toBe(200);
    return { ...h, job, part, part1 };
  }

  it("stores the fingerprint with the job and shows it to the page", async () => {
    const { job, row } = await started();
    expect(job.files[0].fingerprint).toBe(PRINT);
    expect(JSON.parse(String((await row(job.id))!.files))[0].fingerprint).toBe(PRINT);
  });

  it("refuses to continue a file whose fingerprint differs, or isn't sent", async () => {
    const { job, part, call } = await started();
    const tail = new Uint8Array(4).fill(9);
    for (const headers of [{ "x-file-fingerprint": OTHER }, {}] as Record<string, string>[]) {
      const res = await part(2, tail, headers);
      expect(res.status).toBe(409);
      expect(await res.text()).toBe(
        "site-orthomosaic.tiff changed since this upload started, so it can't be continued. Start that file over to upload it again from the beginning.",
      );
    }
    const done = await call("POST", `jobs/${job.id}/files/0/complete`, undefined, { "x-file-fingerprint": OTHER });
    expect(done.status).toBe(409);
    expect(((await (await call("GET", `jobs/${job.id}`)).json()) as JobView).partsDone).toEqual({ 0: [1] });
  });

  it("continues with the same file", async () => {
    const { job, part, call } = await started();
    const same = { "x-file-fingerprint": PRINT };
    expect((await part(2, new Uint8Array(4).fill(9), same)).status).toBe(200);
    expect((await call("POST", `jobs/${job.id}/files/0/complete`, undefined, same)).status).toBe(200);
  });

  it("starts a changed file over: its parts are dropped and the new fingerprint is kept", async () => {
    const { job, part, call, r2, row } = await started();
    const res = await call("POST", `jobs/${job.id}/files/0/restart`, { fingerprint: OTHER });
    expect(res.status).toBe(200);
    const view = (await res.json()) as JobView;
    expect(view.partsDone).toEqual({});
    expect(view.files[0]).toMatchObject({ done: false, fingerprint: OTHER });
    expect(JSON.parse(String((await row(job.id))!.files))[0].uploadId).toBeNull();
    expect(r2.uploads.size).toBe(0); // the old multipart upload was aborted
    // The old file can no longer continue; the new one uploads from part 1.
    expect((await part(1, tiffBytes(50 * 1024 * 1024), { "x-file-fingerprint": PRINT })).status).toBe(409);
    expect((await part(1, tiffBytes(50 * 1024 * 1024), { "x-file-fingerprint": OTHER })).status).toBe(200);
    expect((await call("POST", `jobs/${job.id}/files/0/restart`, { fingerprint: "nope" })).status).toBe(400);
  });

  it("starts a finished file over too", async () => {
    const h = await flightsHarness();
    const job = await h.newJob("20261117", 16, { fingerprint: PRINT });
    const same = { "x-file-fingerprint": PRINT };
    await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, tiffBytes(16), same);
    expect((await h.call("POST", `jobs/${job.id}/files/0/complete`, undefined, same)).status).toBe(200);
    expect(h.r2.keys()).toHaveLength(1);
    const res = await h.call("POST", `jobs/${job.id}/files/0/restart`, { fingerprint: OTHER });
    expect(((await res.json()) as JobView).files[0].done).toBe(false);
    expect(h.r2.keys()).toEqual([]);
  });

  it("lets an upload from before fingerprints resume as it did", async () => {
    const h = await flightsHarness();
    const job = await h.newJob();
    expect(job.files[0].fingerprint).toBeUndefined();
    expect((await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, tiffBytes(16))).status).toBe(200);
    expect((await h.call("POST", `jobs/${job.id}/files/0/complete`)).status).toBe(200);
  });

  it("refuses a fingerprint that isn't one when the job is created", async () => {
    const h = await flightsHarness();
    await expect(h.newJob("20261117", 16, { fingerprint: "xyz" })).rejects.toThrow("400");
  });
});

describe("each part's hash", () => {
  it("accepts a part whose bytes match the hash sent with it", async () => {
    const h = await flightsHarness();
    const job = await h.newJob();
    const bytes = tiffBytes(16);
    const res = await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, bytes, { "x-part-sha256": sha(bytes) });
    expect(res.status).toBe(200);
    expect((await h.call("POST", `jobs/${job.id}/files/0/complete`)).status).toBe(200);
  });

  it("refuses a part that arrived different, and forgets it, so it is sent again", async () => {
    const h = await flightsHarness();
    const job = await h.newJob();
    const bytes = tiffBytes(16);
    expect((await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, bytes, { "x-part-sha256": sha(bytes) })).status).toBe(200);
    const res = await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, tiffBytes(16, 8), { "x-part-sha256": sha(bytes) });
    expect(res.status).toBe(422);
    expect(await res.text()).toContain("didn't arrive as it was sent");
    expect(((await (await h.call("GET", `jobs/${job.id}`)).json()) as JobView).partsDone).toEqual({});
    expect((await h.call("POST", `jobs/${job.id}/files/0/complete`)).status).toBe(400);
    expect((await h.call("PUT", `jobs/${job.id}/files/0/parts/1`, bytes, { "x-part-sha256": "zz" })).status).toBe(400);
  });
});
