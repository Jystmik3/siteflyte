// scripts/smoke.mjs, the outside check of a deployed copy, against a local fake server: one that
// answers the way a copy should, and the same with one thing broken at a time.
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { report, smoke } from "../../scripts/smoke.mjs";

const SECURITY = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "permissions-policy": "camera=(), microphone=(), geolocation=(self)",
};

type Break =
  | "health"
  | "home"
  | "headers"
  | "csp"
  | "share-status"
  | "share-cache"
  | "share-robots"
  | "data"
  | null;
let broken: Break = null;

function copy(req: IncomingMessage, res: ServerResponse) {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  const headers: Record<string, string> =
    broken === "headers" ? {} : { ...SECURITY };
  const send = (
    status: number,
    body: string,
    extra: Record<string, string> = {},
  ) => {
    res.writeHead(status, { ...headers, ...extra });
    res.end(body);
  };
  if (path === "/health")
    return broken === "health"
      ? send(500, "Something went wrong.")
      : send(
          200,
          JSON.stringify({
            ok: true,
            revision: "abc",
            protocol: 2,
            migrations: "0015_job_activity.sql",
          }),
          {
            "content-type": "application/json",
          },
        );
  if (path === "/")
    return broken === "home"
      ? send(200, "<html>the app</html>")
      : send(302, "", {
          location: "http://" + req.headers.host + "/sign-in",
          "cache-control": "no-store",
        });
  if (path === "/sign-in")
    return send(
      200,
      "<html>sign in</html>",
      broken === "csp"
        ? {}
        : { "content-security-policy": "default-src 'self'" },
    );
  if (path.startsWith("/s/"))
    return send(
      broken === "share-status" ? 200 : 404,
      "This link is not active.",
      {
        ...(broken === "share-robots"
          ? {}
          : { "x-robots-tag": "noindex, nofollow" }),
        "cache-control":
          broken === "share-cache" ? "public, max-age=60" : "private, no-store",
      },
    );
  if (path.startsWith("/data/"))
    return broken === "data" ? send(200, "{}") : send(404, "Not found");
  send(404, "Not found");
}

let base = "";
const server = createServer(copy);
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const failing = async (b: Break) => {
  broken = b;
  try {
    return (await smoke(base)).filter((r) => !r.ok);
  } finally {
    broken = null;
  }
};

describe("smoke", () => {
  it("passes a copy that answers as it should", async () => {
    const results = await smoke(base);
    expect(results).toHaveLength(5);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    const { ok, text } = report(base, results);
    expect(ok).toBe(true);
    expect(text).toMatch(/All 5 checks passed/);
  });

  it.each([
    ["health", /health/],
    ["home", /home page/],
    ["csp", /sign-in page/],
    ["share-status", /share link/],
    ["share-cache", /share link/],
    ["share-robots", /share link/],
    ["data", /flight file/],
  ] as const)("fails when %s is wrong, naming that check", async (b, name) => {
    const failed = await failing(b);
    expect(failed).toHaveLength(1);
    expect(failed[0].name).toMatch(name);
    expect(failed[0].detail).not.toBe("");
  });

  it("fails every page check when the security headers are missing", async () => {
    const failed = await failing("headers");
    expect(failed.map((r) => r.name)).toEqual([
      expect.stringMatching(/home page/),
      expect.stringMatching(/sign-in page/),
      expect.stringMatching(/share link/),
    ]);
    expect(failed[0].detail).toMatch(/x-frame-options/);
  });

  it("reports a copy that does not answer at all, without throwing", async () => {
    const results = await smoke("http://127.0.0.1:9", { timeoutMs: 2000 });
    expect(results.every((r) => !r.ok && /no answer/.test(r.detail))).toBe(
      true,
    );
    const { ok, text } = report("http://127.0.0.1:9", results);
    expect(ok).toBe(false);
    expect(text).toMatch(/5 of 5 checks failed/);
  });
});
