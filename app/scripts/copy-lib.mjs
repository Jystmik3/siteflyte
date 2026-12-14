// The parts of the install and update commands (copy-new.mjs, copy-update.mjs) that only work
// on text: names, the copy's config file, and reading addresses out of command output. No
// network and no commands here, so the tests can run all of it (src/server/copyCommand.test.ts).
import { randomBytes } from "node:crypto";

const NAME = /^[a-z][a-z0-9-]{0,29}$/;

/** Every name a copy uses, from its one short name. Throws, in plain words, on a bad name. */
export function copyNames(name) {
  if (typeof name !== "string" || !NAME.test(name) || name.endsWith("-"))
    throw new Error(
      "The copy's name must start with a letter and hold only lowercase letters, digits and dashes (30 at most), for example: acme",
    );
  return {
    worker: `siteflyte-${name}`,
    database: `siteflyte-${name}`,
    bucket: `siteflyte-${name}-files`,
    converter: `siteflyte-converter-${name}`,
    config: `wrangler.${name}.jsonc`,
  };
}

/** A host name such as "acme.siteflyte.app", lowercased. Throws on anything else. */
export function checkDomain(domain) {
  const d = String(domain ?? "")
    .trim()
    .toLowerCase();
  if (
    !/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)
  )
    throw new Error(
      "--domain must be a host name with nothing else, for example: acme.example.com",
    );
  return d;
}

/** An address sign-in emails come from, or "" when none was given. Throws on a bad one. */
export function checkEmailFrom(address) {
  const a = String(address ?? "").trim();
  if (a === "") return "";
  if (!/^[A-Za-z0-9._+-]{1,64}@([A-Za-z0-9-]+\.)+[A-Za-z]{2,63}$/.test(a))
    throw new Error(
      "--email-from must be an email address, for example: signin@example.com",
    );
  return a;
}

/** Plain setting text for the config file: one line, 200 characters at most. */
export function checkText(label, value) {
  const v = String(value ?? "").trim();
  if (/[\r\n\u0000-\u001f]/.test(v) || v.length > 200)
    throw new Error(`${label} must be one line of at most 200 characters`);
  return v;
}

/** A long random key for CONVERTER_KEY. */
export const newKey = () => randomBytes(32).toString("base64url");

/** JSONC text without its comments (strings are left alone, so "https://…" survives). */
export function stripJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  // Trailing commas are allowed in JSONC.
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function setOne(source, pattern, value, what) {
  let count = 0;
  const out = source.replace(
    pattern,
    (_, before, after) => (count++, `${before}${value}${after}`),
  );
  if (count !== 1)
    throw new Error(
      `The config template has ${count} places for ${what}; expected one.`,
    );
  return out;
}
const quoted = (v) => JSON.stringify(String(v)).slice(1, -1);

/** `text` with the var `key` set to `value`. The var must already be in the file, once. */
export function setVar(text, key, value) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(key))
    throw new Error(`Not a setting name: ${key}`);
  return setOne(
    text,
    new RegExp(`("${key}":\\s*")(?:[^"\\\\]|\\\\.)*(")`, "g"),
    quoted(value),
    `"${key}"`,
  );
}

/**
 * A new copy's config file, made from app/wrangler.jsonc: its names, database id, address and
 * settings filled in. Secrets never go in this file.
 */
export function renderConfig(template, s) {
  let out = template;
  out = setOne(out, /(^\s*"name":\s*")[^"]*(")/gm, s.worker, "the Worker name");
  out = setOne(
    out,
    /("database_name":\s*")[^"]*(")/g,
    s.database,
    "database_name",
  );
  out = setOne(
    out,
    /("database_id":\s*")[^"]*(")/g,
    s.databaseId,
    "database_id",
  );
  out = setOne(out, /("bucket_name":\s*")[^"]*(")/g, s.bucket, "bucket_name");
  for (const [key, value] of Object.entries(s.vars ?? {}))
    out = setVar(out, key, value);
  // The copy's own address: wrangler makes the DNS record and certificate on deploy.
  out = setOne(
    out,
    /(\n)\s*\/\/ A custom domain is added per copy, for example:\s*\n\s*\/\/ "routes":[^\n]*(\n)/g,
    `,\n  "routes": [{ "pattern": "${s.domain}", "custom_domain": true }]`,
    "the custom domain note",
  );
  const head = `// The copy "${s.name}" (not committed: it holds this copy's database id and address).\n// Made by \`pnpm copy:new\`. Deploy with \`pnpm copy:update ${s.name}\`.\n`;
  out = head + out.replace(/^(?:\/\/[^\n]*\n)+/, "");
  // Fail here, not at deploy, if the result is not valid.
  readCopyConfig(out);
  return out;
}

/** What the commands need to know about a copy, read from its config file. */
export function readCopyConfig(text) {
  let c;
  try {
    c = JSON.parse(stripJsonc(text));
  } catch (e) {
    throw new Error(
      `The config file is not valid JSON with comments: ${e.message}`,
    );
  }
  const db = (c.d1_databases ?? []).find((d) => d.binding === "DB");
  const bucket = (c.r2_buckets ?? []).find((b) => b.binding === "files");
  const route = (c.routes ?? []).find((r) => r.custom_domain === true);
  if (!c.name || !db?.database_id || !db?.database_name || !bucket?.bucket_name)
    throw new Error(
      "The config file needs a name, the DB database (name and id) and the files bucket.",
    );
  const converterUrl = String(c.vars?.CONVERTER_URL ?? "");
  let converter = null;
  try {
    const host = new URL(converterUrl).hostname;
    if (host.endsWith(".workers.dev")) converter = host.split(".")[0];
  } catch {
    /* no converter set */
  }
  return {
    worker: c.name,
    database: db.database_name,
    databaseId: db.database_id,
    bucket: bucket.bucket_name,
    domain: route?.pattern ?? null,
    converterUrl,
    converter,
  };
}

/** The converter's workers.dev address, read from the deploy job's log; null when not there. */
export function converterAddress(log, converter) {
  if (!/^[a-z0-9-]+$/.test(converter)) return null;
  const m = new RegExp(
    `https://${converter}\\.[a-z0-9-]+\\.workers\\.dev`,
  ).exec(String(log));
  return m ? m[0] : null;
}

/** { owner, repo } from a GitHub remote address (https or ssh); null for anything else. */
export function repoFromRemote(url) {
  const m =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      String(url ?? "").trim(),
    );
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** The id of a D1 database by name, from `wrangler d1 list --json` output; null when absent. */
export function databaseIdFrom(listOutput, name) {
  const text = String(listOutput);
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end < start)
    throw new Error("Could not read the list of databases from Wrangler.");
  const rows = JSON.parse(text.slice(start, end + 1));
  const hit = rows.find((r) => r.name === name);
  return hit ? String(hit.uuid ?? hit.database_id ?? "") || null : null;
}

/** Options and plain arguments from a command line. `flags` take no value. */
export function parseArgs(argv, { values = [], flags = [] }) {
  const args = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) args.push(a);
    else if (flags.includes(a.slice(2))) opts[a.slice(2)] = true;
    else if (values.includes(a.slice(2))) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--"))
        throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = argv[++i];
    } else throw new Error(`Unknown option ${a}`);
  }
  return { args, opts };
}

/**
 * Runs `once` again when it fails in a way that may pass: up to `tries` runs in all, waiting
 * 2 s, 4 s, 8 s... between them (`wait` does the waiting). `again(error)` says whether a
 * failure is worth another run; the last failure is thrown.
 */
export async function withRetries(
  once,
  {
    tries = 5,
    again = () => true,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  for (let n = 1; ; n++) {
    try {
      return await once();
    } catch (e) {
      if (n >= tries || !again(e)) throw e;
      await wait(1000 * 2 ** n);
    }
  }
}

/**
 * Sends a request that starts something (such as a GitHub workflow run) where a repeat could
 * start it twice. When `send` fails in a way `again(error)` says may pass, `started()` is asked
 * whether the first try got through anyway; only when it says no is the request sent again, up
 * to `tries` sends in all, waiting 2 s, 4 s, 8 s... between them. Returns what `started()`
 * found when a failed send had in fact got through, or null when a send succeeded.
 */
export async function sendOnce(
  send,
  started,
  {
    tries = 4,
    again = () => true,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  for (let n = 1; ; n++) {
    try {
      await send();
      return null;
    } catch (e) {
      if (!again(e)) throw e;
      await wait(1000 * 2 ** n);
      const found = await started();
      if (found) return found;
      if (n >= tries) throw e;
    }
  }
}
