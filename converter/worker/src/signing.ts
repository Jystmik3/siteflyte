/*
 * Signed requests between the portal and the converter (portal → converter `POST /jobs`,
 * converter → portal `POST /converter/claim`). Headers `x-wdd-time` (Unix seconds) and
 * `x-wdd-sig`: lowercase hex HMAC-SHA256, keyed with CONVERTER_KEY, over
 * `${time}.${method}.${pathname}.${body}`. A request more than 5 minutes off is refused.
 * The same module is in the portal repo (src/server/signing.ts); keep the two alike.
 */

const MAX_SKEW_S = 300;
const enc = new TextEncoder();

function hmacKey(key: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

const message = (
  time: number | string,
  method: string,
  pathname: string,
  body: string,
) => enc.encode(`${time}.${method}.${pathname}.${body}`);

export async function sign(
  key: string,
  time: number,
  method: string,
  pathname: string,
  body: string,
): Promise<string> {
  const mac = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(key, "sign"),
    message(time, method, pathname, body),
  );
  return [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verify(
  key: string,
  req: {
    method: string;
    pathname: string;
    body: string;
    time: string | null;
    sig: string | null;
  },
  now: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!key || !req.time || !req.sig) return false;
  if (!/^\d{1,12}$/.test(req.time) || !/^[0-9a-f]{64}$/.test(req.sig))
    return false;
  if (Math.abs(now - Number(req.time)) > MAX_SKEW_S) return false;
  const sig = new Uint8Array(32);
  for (let i = 0; i < 32; i++)
    sig[i] = parseInt(req.sig.slice(i * 2, i * 2 + 2), 16);
  // crypto.subtle.verify compares in constant time.
  return crypto.subtle.verify(
    "HMAC",
    await hmacKey(key, "verify"),
    sig,
    message(req.time, req.method, req.pathname, req.body),
  );
}
