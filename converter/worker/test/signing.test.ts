import { describe, expect, it } from "vitest";
import { sign, verify } from "../src/signing";

// The portal's vector (src/server/signing.test.ts there computes it with node:crypto's
// createHmac("sha256", KEY).update(`${TIME}.POST./jobs.${BODY}`)); written out here so the
// Worker's types need no Node.
const KEY = "test-key";
const TIME = 1764800000;
const BODY = '{"a":1}';
const EXPECTED =
  "bfb3fa25c81366605b85f3b91790512db699258ca6d092063433e8c325e48428";

const req = (over: Partial<Parameters<typeof verify>[1]> = {}) => ({
  method: "POST",
  pathname: "/jobs",
  body: BODY,
  time: String(TIME),
  sig: EXPECTED,
  ...over,
});

describe("sign", () => {
  it("is lowercase hex HMAC-SHA256 over time.method.pathname.body", async () => {
    expect(await sign(KEY, TIME, "POST", "/jobs", BODY)).toBe(EXPECTED);
  });
});

describe("verify", () => {
  it("accepts the signature at its time", async () => {
    expect(await verify(KEY, req(), TIME)).toBe(true);
  });

  it("refuses it 301 s later", async () => {
    expect(await verify(KEY, req(), TIME + 301)).toBe(false);
    expect(await verify(KEY, req(), TIME - 301)).toBe(false);
  });

  it("refuses a body with one byte changed", async () => {
    expect(await verify(KEY, req({ body: '{"a":2}' }), TIME)).toBe(false);
  });

  it("refuses a missing header", async () => {
    expect(await verify(KEY, req({ sig: null }), TIME)).toBe(false);
    expect(await verify(KEY, req({ time: null }), TIME)).toBe(false);
  });

  it("refuses another key, method or path, and no key at all", async () => {
    expect(await verify("other-key", req(), TIME)).toBe(false);
    expect(await verify(KEY, req({ method: "PUT" }), TIME)).toBe(false);
    expect(await verify(KEY, req({ pathname: "/claim" }), TIME)).toBe(false);
    expect(await verify("", req(), TIME)).toBe(false);
    expect(await verify(KEY, req({ sig: EXPECTED.toUpperCase() }), TIME)).toBe(
      false,
    );
  });
});
