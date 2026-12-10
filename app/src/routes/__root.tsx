import { createRootRoute, HeadContent, Scripts, useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import { Toaster } from "sonner";
import { Theme } from "@astryxdesign/core/theme";
import {
  applyThemePreference,
  themePreferenceInitScript,
  useThemePreference,
} from "@/client/lib/theme";
// app.css loads the theme's stylesheet itself, after the layer order; the built
// theme object is imported directly so no second copy of its CSS loads first.
import { siteflyteTheme } from "@/themes/siteflyte/siteflyte.js";
import appCss from "@/client/styles/app.css?url";
import { getMe } from "@/serverFunctions/accounts";
import { DEFAULT_SOURCE_URL } from "@/server/settings";

export const Route = createRootRoute({
  // Who is signed in, for the bar on every page. Signed out (the sign-in page): nobody.
  // Kept for a minute, so moving between pages does not ask again each time. Signing in and
  // out are full page loads, which always ask.
  staleTime: 60_000,
  loader: async () => {
    try {
      return await getMe();
    } catch {
      return { me: null, sourceUrl: DEFAULT_SOURCE_URL };
    }
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  shellComponent: RootDocument,
});

/** Toasts ("Copied") in the app's theme. */
function ThemedToaster() {
  const { themePreference } = useThemePreference();
  return <Toaster theme={themePreference} position="bottom-right" />;
}

/** Is the OS set to dark? Follows changes live. Server render assumes light. */
const DARK_QUERY = "(prefers-color-scheme: dark)";
function subscribeToOsScheme(onChange: () => void) {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
function useOsPrefersDark() {
  return useSyncExternalStore(
    subscribeToOsScheme,
    () => window.matchMedia(DARK_QUERY).matches,
    () => false,
  );
}

/**
 * Astryx components follow the same light/dark pick as the rest of the app.
 * "System" is resolved here: given mode "system", Astryx's Theme removes
 * data-theme from <html>, which turns the app's own colors light on a dark OS.
 */
function AstryxTheme({ children }: { children: ReactNode }) {
  const { themePreference } = useThemePreference();
  const osDark = useOsPrefersDark();
  const mode =
    themePreference === "system" ? (osDark ? "dark" : "light") : themePreference;
  return (
    <>
      <Theme theme={siteflyteTheme} mode={mode}>
        {children}
      </Theme>
      <KeepPageTheme mode={mode} />
    </>
  );
}

/**
 * Runs after Theme's layout effect (later sibling), so the first hydrated
 * frame keeps the theme the init script set instead of the server's guess.
 */
function KeepPageTheme({ mode }: { mode: "light" | "dark" }) {
  useLayoutEffect(() => {
    applyThemePreference(mode);
  }, [mode]);
  return null;
}

function RootDocument({ children }: { children: ReactNode }) {
  // This page's nonce (src/server/csp.ts): without it the browser refuses the inline script.
  const nonce = useRouter().options.ssr?.nonce;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Sets the theme before the first paint: dark never flashes light. */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: themePreferenceInitScript }}
        />
        <HeadContent />
      </head>
      <body>
        <AstryxTheme>{children}</AstryxTheme>
        <ThemedToaster />
        <Scripts />
      </body>
    </html>
  );
}
