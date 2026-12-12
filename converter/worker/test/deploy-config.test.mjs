import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deployConfig } from "../scripts/deploy-config.mjs";

const base = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");

describe("deploy config", () => {
  it("fills in the app address and leaves the rest alone", () => {
    const out = deployConfig(base, { portalUrl: "https://portal.example.com" });
    expect(out).toContain('"PORTAL_URL": "https://portal.example.com"');
    expect(out).toContain('"name": "siteflyte-converter"');
    expect(out).toContain('"bucket_name": "siteflyte-files"');
    expect(out).not.toContain("example.siteflyte.app");
  });

  it("names a second copy and its bucket", () => {
    const out = deployConfig(base, { portalUrl: "https://staging.example.com/", name: "conv-staging", bucket: "files-staging" });
    expect(out).toContain('"name": "conv-staging"');
    expect(out).toContain('"bucket_name": "files-staging"');
    expect(out).toContain('"class_name": "Job"');
    expect(out).toContain('"name": "JOBS"');
  });

  it("refuses a missing or unusable app address", () => {
    for (const portalUrl of [undefined, "", "portal.example.com", "http://portal.example.com", "https://portal.example.com/x", "https://a@portal.example.com"])
      expect(() => deployConfig(base, { portalUrl })).toThrow(/PORTAL_URL/);
  });

  it("refuses names that could break the config", () => {
    expect(() => deployConfig(base, { portalUrl: "https://p.example.com", name: 'x", "y' })).toThrow(/CONVERTER_NAME/);
    expect(() => deployConfig(base, { portalUrl: "https://p.example.com", bucket: "Files" })).toThrow(/CONVERTER_BUCKET/);
  });

  const image = `registry.cloudflare.com/${"0".repeat(31)}a/siteflyte-converter@sha256:${"e".repeat(64)}`;

  it("deploys a pre-built image instead of the Dockerfile when given one", () => {
    const out = deployConfig(base, { portalUrl: "https://p.example.com", image });
    expect(out).toContain(`"base": { "image": "${image}" }`);
    expect(out).not.toContain("dockerfile");
    expect(JSON.parse(out.replace(/^\s*\/\/.*$/gm, "")).containers[0].images).toEqual({ base: { image } });
    expect(deployConfig(base, { portalUrl: "https://p.example.com" })).toContain('"dockerfile": "../container/Dockerfile"');
  });

  it("refuses an image that is not digest-pinned in the Cloudflare registry", () => {
    for (const bad of [
      "registry.cloudflare.com/abc/siteflyte-converter:latest",
      image.replace("registry.cloudflare.com", "docker.io"),
      image.replace("@sha256:", ":"),
      `${image}" }, "x": {`,
    ])
      expect(() => deployConfig(base, { portalUrl: "https://p.example.com", image: bad })).toThrow(/CONVERTER_IMAGE/);
  });
});
