// The portal's Astryx theme: Astryx Neutral with SiteFlyte blue as the accent.
// Light #1e5bd8 and dark #4f82ea are the blues the portal used before Astryx.
// Text on the accent is white in both modes (WCAG AA on both blues).
import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";

export const colorModes = ["light", "dark"] as const;

export const siteflyteTheme = defineTheme({
  name: "siteflyte",
  extends: neutralTheme,
  tokens: {
    "--color-accent": ["#1e5bd8", "#4f82ea"],
    "--color-on-accent": ["#ffffff", "#ffffff"],
  },
});
