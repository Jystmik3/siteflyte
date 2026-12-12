// For tests only: the flight routes on the in-memory database and bucket (testDb, testR2),
// with the requests a signed-in pilot's Manage page sends.
import { handleFlights, type JobView } from "./flights";
import { testDb } from "./testDb";
import { testR2 } from "./testR2";

const OWN = { origin: "https://portal.test", "sec-fetch-site": "same-origin" };
const TIFF = [0x49, 0x49, 0x2a, 0x00];

/** A small file that passes the orthomosaic's first-bytes check. */
export function tiffBytes(size: number, fill = 7): Uint8Array {
  const b = new Uint8Array(size).fill(fill);
  b.set(TIFF);
  return b;
}

export async function flightsHarness(site = "DEMO") {
  const db = testDb();
  await db.prepare(`INSERT INTO sites (code, name, created_by) VALUES (?, 'Demo site', 'owner@example.com')`).bind(site).run();
  const r2 = testR2();
  const env = { DB: db, files: r2.files, CONVERTER_KEY: "k", CONVERTER_URL: "https://converter.test" };
  const code = site.toLowerCase();

  /** One request to /data/<code>/flights/<path>. */
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const bytes = body instanceof Uint8Array;
    return handleFlights(
      new Request(`https://portal.test/data/${code}/flights/${path}`, {
        method,
        headers: {
          ...OWN,
          ...(body === undefined
            ? {}
            : bytes
              ? { "content-type": "application/octet-stream", "content-length": String(body.byteLength) }
              : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : bytes ? (body as BodyInit) : JSON.stringify(body),
      }),
      env,
      { code, admin: true, by: "pilot@example.com" },
      path.split("/"),
    );
  };

  /** A new upload of one orthomosaic of `size` bytes (one part). */
  const newJob = async (dir = "20261117", size = 16, extra: Record<string, unknown> = {}) => {
    const res = await call("POST", "jobs", {
      dir,
      label: "",
      replace: false,
      files: [{ role: "ortho", name: "site-orthomosaic.tiff", size, ...extra }],
    });
    if (res.status !== 201) throw new Error(`${res.status} ${await res.text()}`);
    return (await res.json()) as JobView;
  };

  const row = (id: string) =>
    db.prepare(`SELECT * FROM flight_jobs WHERE id = ?`).bind(id).first<Record<string, unknown>>();

  return { db, r2, env, code, call, newJob, row };
}
