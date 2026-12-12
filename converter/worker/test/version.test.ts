import { describe, expect, it } from "vitest";
import { CONVERTER_PROTOCOL, protocolRefusal, version } from "../src/version";

describe("version", () => {
  it("reveals only the revision and the protocol", () => {
    expect(version({ SITEFLYTE_REVISION: "abc123" })).toEqual({ revision: "abc123", protocol: CONVERTER_PROTOCOL });
    expect(version({})).toEqual({ revision: "unknown", protocol: CONVERTER_PROTOCOL });
  });
});

describe("protocolRefusal", () => {
  const env = { SITEFLYTE_REVISION: "abc123" };

  it("lets a job of the same protocol through", () => {
    expect(protocolRefusal(String(CONVERTER_PROTOCOL), env)).toBeNull();
    expect(protocolRefusal(` ${CONVERTER_PROTOCOL} `, env)).toBeNull();
  });

  it("refuses a portal too old to send a protocol, saying the portal is behind", async () => {
    const res = protocolRefusal(null, env)!;
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: "protocol", protocol: CONVERTER_PROTOCOL, revision: "abc123" });
    expect(body.message).toMatch(/portal is on an older version/);
  });

  it("refuses an older portal and a newer one, saying which side is behind", async () => {
    const older = (await protocolRefusal(String(CONVERTER_PROTOCOL - 1), env)!.json()) as { message: string };
    expect(older.message).toMatch(/portal is on an older version/);
    const newer = (await protocolRefusal(String(CONVERTER_PROTOCOL + 1), env)!.json()) as { message: string };
    expect(newer.message).toMatch(/converter is on an older version.*--converter/);
  });

  it("refuses a header that isn't a number", () => {
    expect(protocolRefusal("two", env)!.status).toBe(409);
  });
});
