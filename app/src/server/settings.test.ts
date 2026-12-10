import { describe, expect, it } from "vitest";
import { DEFAULT_SOURCE_URL, sourceUrl, viewerSettings } from "./settings";

describe("viewerSettings", () => {
  it("is neutral with nothing set: SiteFlyte, no contact, no Esri key", () => {
    expect(viewerSettings({})).toEqual({
      org: "SiteFlyte",
      contact: { name: "", phone: "", email: "" },
      esriKey: null,
      sourceUrl: DEFAULT_SOURCE_URL,
    });
    expect(viewerSettings({ ORG_NAME: "  ", ESRI_KEY: "" }).org).toBe(
      "SiteFlyte",
    );
  });

  it("passes the copy's own values through, trimmed", () => {
    expect(
      viewerSettings({
        ORG_NAME: " Example Drones ",
        CONTACT_NAME: "Pat Example",
        CONTACT_PHONE: "555-0100",
        CONTACT_EMAIL: " pat@example.com ",
        ESRI_KEY: " AAPKabcdef0123456789_-. ",
      }),
    ).toEqual({
      org: "Example Drones",
      contact: {
        name: "Pat Example",
        phone: "555-0100",
        email: "pat@example.com",
      },
      esriKey: "AAPKabcdef0123456789_-.",
      sourceUrl: DEFAULT_SOURCE_URL,
    });
  });

  it("drops an Esri key that could not go into a tile address", () => {
    expect(viewerSettings({ ESRI_KEY: "short" }).esriKey).toBeNull();
    expect(
      viewerSettings({ ESRI_KEY: "abcdefghij&token=other" }).esriKey,
    ).toBeNull();
    expect(
      viewerSettings({ ESRI_KEY: 'abcdefghij"><script>' }).esriKey,
    ).toBeNull();
  });

  it("caps long text", () => {
    expect(
      viewerSettings({ CONTACT_NAME: "x".repeat(500) }).contact.name,
    ).toHaveLength(200);
  });
});

describe("sourceUrl", () => {
  it("is the project's repository unless the copy names its own", () => {
    expect(sourceUrl({})).toBe(DEFAULT_SOURCE_URL);
    expect(sourceUrl({ SOURCE_URL: "  " })).toBe(DEFAULT_SOURCE_URL);
    expect(sourceUrl({ SOURCE_URL: " https://git.example.com/acme/siteflyte " })).toBe(
      "https://git.example.com/acme/siteflyte",
    );
  });

  it("falls back for anything that is not a plain https address", () => {
    for (const bad of [
      "http://example.com/code",
      "javascript:alert(1)",
      "//example.com/code",
      "example.com/code",
      "https://user:pass@example.com/code",
      'https://example.com/"><script>',
      "https://example.com/a b",
      "https://example.com/" + "x".repeat(400),
    ]) {
      expect(sourceUrl({ SOURCE_URL: bad })).toBe(DEFAULT_SOURCE_URL);
    }
  });
});
