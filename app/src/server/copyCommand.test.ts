// The install and update commands (scripts/copy-new.mjs, copy-update.mjs): the parts that
// only work on text. The real template (wrangler.jsonc) is used, so a change to it that the
// install can no longer fill in fails here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkDomain,
  checkEmailFrom,
  converterAddress,
  copyNames,
  databaseIdFrom,
  newKey,
  parseArgs,
  readCopyConfig,
  renderConfig,
  repoFromRemote,
  setVar,
  stripJsonc,
  sendOnce,
  withRetries,
} from "../../scripts/copy-lib.mjs";

const template = readFileSync(
  new URL("../../wrangler.jsonc", import.meta.url),
  "utf8",
);
const ID = "11111111-2222-3333-4444-555555555555";
const render = (vars: Record<string, string> = {}) =>
  renderConfig(template, {
    name: "acme",
    ...copyNames("acme"),
    databaseId: ID,
    domain: "acme.example.com",
    vars,
  });

describe("copy names", () => {
  it("makes every name from the short one", () => {
    expect(copyNames("acme")).toEqual({
      worker: "siteflyte-acme",
      database: "siteflyte-acme",
      bucket: "siteflyte-acme-files",
      converter: "siteflyte-converter-acme",
      config: "wrangler.acme.jsonc",
    });
  });
  it("refuses names that could not be a Worker, a bucket or a file name", () => {
    for (const bad of [
      "",
      "Acme",
      "1acme",
      "a b",
      "a;rm",
      "../x",
      "a".repeat(31),
      "acme-",
      undefined,
    ])
      expect(() => copyNames(bad)).toThrow();
  });
});

describe("checks on what the installer types", () => {
  it("takes a host name only", () => {
    expect(checkDomain(" Acme.Example.com ")).toBe("acme.example.com");
    for (const bad of [
      "https://acme.example.com",
      "acme",
      "acme.example.com/x",
      "a b.com",
      "",
      "x.com;ls",
    ])
      expect(() => checkDomain(bad)).toThrow();
  });
  it("takes an email address or nothing for the sender", () => {
    expect(checkEmailFrom("signin@example.com")).toBe("signin@example.com");
    expect(checkEmailFrom(undefined)).toBe("");
    expect(() => checkEmailFrom('a"b@example.com')).toThrow();
    expect(() => checkEmailFrom("nobody")).toThrow();
  });
  it("reads options, and refuses unknown ones and missing values", () => {
    const spec = { values: ["domain"], flags: ["reuse"] };
    expect(
      parseArgs(["acme", "--domain", "a.example.com", "--reuse"], spec),
    ).toEqual({
      args: ["acme"],
      opts: { domain: "a.example.com", reuse: true },
    });
    expect(() => parseArgs(["--nope"], spec)).toThrow();
    expect(() => parseArgs(["--domain"], spec)).toThrow();
    expect(() => parseArgs(["--domain", "--reuse"], spec)).toThrow();
  });
  it("makes a long key, different every time", () => {
    expect(newKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newKey()).not.toBe(newKey());
  });
});

describe("the copy's config file", () => {
  it("fills in the template and reads back", () => {
    const text = render({
      EMAIL_FROM: "signin@example.com",
      ORG_NAME: 'Acme "Drones"',
      CONVERTER_URL: "https://siteflyte-converter-acme.example-sub.workers.dev",
    });
    expect(readCopyConfig(text)).toEqual({
      worker: "siteflyte-acme",
      database: "siteflyte-acme",
      databaseId: ID,
      bucket: "siteflyte-acme-files",
      domain: "acme.example.com",
      converterUrl: "https://siteflyte-converter-acme.example-sub.workers.dev",
      converter: "siteflyte-converter-acme",
    });
    const parsed = JSON.parse(stripJsonc(text));
    expect(parsed.vars.ORG_NAME).toBe('Acme "Drones"');
    expect(parsed.vars.EMAIL_FROM).toBe("signin@example.com");
    expect(parsed.routes).toEqual([
      { pattern: "acme.example.com", custom_domain: true },
    ]);
    // What deploy-copy.mjs insists on.
    expect(parsed.workers_dev).toBe(false);
    expect(parsed.preview_urls).toBe(false);
    // No placeholder left behind.
    expect(text).not.toContain("00000000-0000-0000-0000-000000000000");
  });
  it("has no secret in it", () => {
    expect(render()).not.toMatch(/"(CONVERTER_KEY|RESEND_API_KEY)"\s*:/);
  });
  it("sets one var later without touching the rest", () => {
    const before = render();
    const after = setVar(
      before,
      "CONVERTER_URL",
      "https://c.example-sub.workers.dev",
    );
    expect(readCopyConfig(after).converterUrl).toBe(
      "https://c.example-sub.workers.dev",
    );
    expect(after.replace("https://c.example-sub.workers.dev", "")).toBe(before);
    expect(() => setVar(before, "NOT_THERE", "x")).toThrow();
  });
  it("says no converter when the address is empty or not a workers.dev one", () => {
    expect(readCopyConfig(render()).converter).toBeNull();
    expect(
      readCopyConfig(render({ CONVERTER_URL: "https://convert.example.com" }))
        .converter,
    ).toBeNull();
  });
  it("strips comments but not addresses inside strings", () => {
    expect(
      JSON.parse(
        stripJsonc(
          '{ // one\n "a": "https://x.example/y", /* two */ "b": [1,2,], }',
        ),
      ),
    ).toEqual({
      a: "https://x.example/y",
      b: [1, 2],
    });
  });
});

describe("reading command output", () => {
  it("finds the converter's address in a deploy log", () => {
    const log =
      "Uploaded siteflyte-converter-acme (4.1 sec)\n  https://siteflyte-converter-acme.example-sub.workers.dev\nDone";
    expect(converterAddress(log, "siteflyte-converter-acme")).toBe(
      "https://siteflyte-converter-acme.example-sub.workers.dev",
    );
    expect(converterAddress(log, "siteflyte-converter-other")).toBeNull();
    expect(converterAddress(log, "bad name")).toBeNull();
  });
  it("finds a database id by name", () => {
    const out = `noise\n[{"uuid":"${ID}","name":"siteflyte-acme"},{"uuid":"x","name":"other"}]\n`;
    expect(databaseIdFrom(out, "siteflyte-acme")).toBe(ID);
    expect(databaseIdFrom(out, "missing")).toBeNull();
    expect(() => databaseIdFrom("no list here", "x")).toThrow();
  });
  it("reads the GitHub repository from the remote address", () => {
    const want = { owner: "example", repo: "siteflyte" };
    expect(repoFromRemote("https://github.com/example/siteflyte.git")).toEqual(
      want,
    );
    expect(repoFromRemote("https://github.com/example/siteflyte")).toEqual(
      want,
    );
    expect(repoFromRemote("git@github.com:example/siteflyte.git")).toEqual(
      want,
    );
    expect(
      repoFromRemote("https://gitlab.com/example/siteflyte.git"),
    ).toBeNull();
  });
});

describe("withRetries", () => {
  const drop = () => {
    throw new TypeError("fetch failed");
  };

  it("runs again after a dropped connection, waiting longer each time", async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await withRetries(
      async () => (++calls < 3 ? drop() : "ok"),
      { wait: async (ms) => void waits.push(ms) },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(waits).toEqual([2000, 4000]);
  });

  it("gives up after the last try with the last failure", async () => {
    let calls = 0;
    await expect(
      withRetries(async () => (calls++, drop()), {
        tries: 5,
        wait: async () => {},
      }),
    ).rejects.toThrow("fetch failed");
    expect(calls).toBe(5);
  });

  it("doesn't run again when the failure won't pass", async () => {
    let calls = 0;
    await expect(
      withRetries(async () => (calls++, drop()), {
        again: () => false,
        wait: async () => {},
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("sendOnce", () => {
  const drop = () => {
    throw new TypeError("fetch failed");
  };
  const noWait = { wait: async () => {} };

  it("sends once when the first send is answered", async () => {
    let sends = 0;
    let checks = 0;
    const found = await sendOnce(
      async () => void sends++,
      async () => (checks++, null),
      noWait,
    );
    expect(found).toBeNull();
    expect([sends, checks]).toEqual([1, 0]);
  });

  it("doesn't send again when the dropped send got through", async () => {
    let sends = 0;
    const found = await sendOnce(
      async () => (sends++, drop()),
      async () => ({ id: 7 }),
      noWait,
    );
    expect(found).toEqual({ id: 7 });
    expect(sends).toBe(1);
  });

  it("sends again only after seeing nothing started", async () => {
    const log: string[] = [];
    let sends = 0;
    const found = await sendOnce(
      async () => (log.push("send"), ++sends < 2 ? drop() : undefined),
      async () => (log.push("check"), null),
      noWait,
    );
    expect(found).toBeNull();
    expect(log).toEqual(["send", "check", "send"]);
  });

  it("gives up after the last try with the last failure", async () => {
    let sends = 0;
    await expect(
      sendOnce(
        async () => (sends++, drop()),
        async () => null,
        { tries: 4, ...noWait },
      ),
    ).rejects.toThrow("fetch failed");
    expect(sends).toBe(4);
  });

  it("doesn't retry a failure that won't pass", async () => {
    let sends = 0;
    await expect(
      sendOnce(
        async () => (sends++, drop()),
        async () => null,
        { again: () => false, ...noWait },
      ),
    ).rejects.toThrow("fetch failed");
    expect(sends).toBe(1);
  });
});
