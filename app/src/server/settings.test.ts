import { describe, expect, it } from "vitest";
import { viewerSettings } from "./settings";

describe("viewerSettings", () => {
  it("is neutral with nothing set: SiteFlyte, no contact, no Esri key", () => {
    expect(viewerSettings({})).toEqual({
      org: "SiteFlyte",
      contact: { name: "", phone: "", email: "" },
      esriKey: null,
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
