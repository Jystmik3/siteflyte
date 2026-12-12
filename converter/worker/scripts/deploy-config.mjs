// Writes wrangler.deploy.jsonc: wrangler.jsonc with this copy's own names filled in, so one
// repository can deploy more than one converter (a live one and a staging one, or your own).
// Used by the converter workflow; by hand:
//   PORTAL_URL=https://portal.example.com node scripts/deploy-config.mjs && npx wrangler deploy -c wrangler.deploy.jsonc
// Settings (environment):
//   PORTAL_URL        required  the address of the app this converter reports to (https)
//   CONVERTER_NAME    optional  the Worker's name            (default: as in wrangler.jsonc)
//   CONVERTER_BUCKET  optional  the R2 bucket the app uses   (default: as in wrangler.jsonc)
//   CONVERTER_IMAGE   optional  a digest-pinned image already in the account's Cloudflare
//                               registry (registry.cloudflare.com/<account>/<repo>@sha256:...):
//                               deployed as it is instead of building ../container/Dockerfile.
//                               The converter workflow sets it to the image it built and tested.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const IMAGE = /^registry\.cloudflare\.com\/[a-f0-9]{32}\/[a-z0-9][a-z0-9._-]{0,127}@sha256:[a-f0-9]{64}$/;

/** The config text with the settings filled in. Throws, in plain words, on anything unusable. */
export function deployConfig(text, { portalUrl, name, bucket, image }) {
  let url;
  try {
    url = new URL(portalUrl ?? "");
  } catch {
    throw new Error("PORTAL_URL must be the app's full address, for example https://portal.example.com");
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username)
    throw new Error("PORTAL_URL must be an https address with nothing after the host name");
  for (const [label, v] of [["CONVERTER_NAME", name], ["CONVERTER_BUCKET", bucket]])
    if (v && !NAME.test(v)) throw new Error(`${label} may hold only lowercase letters, digits and dashes`);
  if (image && !IMAGE.test(image))
    throw new Error("CONVERTER_IMAGE must be registry.cloudflare.com/<account id>/<repository>@sha256:<digest>");

  const set = (source, pattern, value, what) => {
    let count = 0;
    const out = source.replace(pattern, (_, before, after) => (count++, `${before}${value}${after}`));
    if (count !== 1) throw new Error(`wrangler.jsonc: expected one ${what}, found ${count}`);
    return out;
  };
  let out = set(text, /("PORTAL_URL":\s*")[^"]*(")/g, url.origin, "PORTAL_URL");
  if (name) out = set(out, /(^\s*"name":\s*")[^"]*(")/gm, name, "top-level name");
  if (bucket) out = set(out, /("bucket_name":\s*")[^"]*(")/g, bucket, "bucket_name");
  if (image)
    out = set(out, /("base":\s*\{\s*)"dockerfile":\s*"[^"]*"(\s*\})/g, `"image": "${image}"`, "base image dockerfile");
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = new URL("../", import.meta.url);
  try {
    const out = deployConfig(readFileSync(new URL("wrangler.jsonc", here), "utf8"), {
      portalUrl: process.env.PORTAL_URL,
      name: process.env.CONVERTER_NAME,
      bucket: process.env.CONVERTER_BUCKET,
      image: process.env.CONVERTER_IMAGE,
    });
    writeFileSync(new URL("wrangler.deploy.jsonc", here), out);
    console.log("Wrote wrangler.deploy.jsonc");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
