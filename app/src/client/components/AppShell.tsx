import { useLoaderData } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Layout";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
} from "@astryxdesign/core/Layout";
import { Text } from "@astryxdesign/core/Text";
import { WhatsNew } from "@/client/components/WhatsNew";
import { ThemePreferenceRadio } from "@/client/components/ThemePreferenceMenuItems";

/** The column the bar and the page share. */
const COLUMN = 768;

/**
 * The frame every page sits in: the bar (name, an optional breadcrumb, the theme pick),
 * then one scrolling column.
 */
export function AppShell({
  nav,
  wide = false,
  children,
}: {
  nav?: ReactNode;
  /** Use the whole window width instead of the reading column (the home page's map). */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div style={{ height: "100dvh" }}>
      <Layout
        height="fill"
        contentWidth={wide ? undefined : COLUMN}
        header={
          <LayoutHeader hasDivider label="SiteFlyte">
            <HStack vAlign="center" gap={4} wrap="wrap">
              <StackItem size="fill">
                <HStack vAlign="center" gap={4} wrap="wrap">
                  <a href="/" aria-label="Your sites">
                    <Text weight="semibold">SiteFlyte</Text>
                  </a>
                  {nav}
                </HStack>
              </StackItem>
              <AccountBar />
              <ThemePreferenceRadio />
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent role="main" padding={6}>
            <VStack gap={wide ? 4 : 8} paddingBlockEnd={wide ? 6 : 10}>
              {children}
              <SourceNote />
            </VStack>
          </LayoutContent>
        }
      />
    </div>
  );
}

/**
 * The foot of every page: what this is and where its source code can be had. The license
 * (AGPL-3.0) asks that everyone who uses a copy can get the code it runs; the address comes
 * from the copy's SOURCE_URL setting (src/server/settings.ts).
 */
export function SourceNote() {
  const { sourceUrl } = useLoaderData({ from: "__root__" });
  return (
    <Text type="supporting" color="secondary">
      SiteFlyte is open-source software (AGPL-3.0).{" "}
      <a href={sourceUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline" }}>
        Source code
      </a>
    </Text>
  );
}

/** Who is signed in, a link to Accounts for an owner, and the two ways to sign out. */
function AccountBar() {
  const { me } = useLoaderData({ from: "__root__" });
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  async function signOut(everywhere: boolean) {
    setBusy(true);
    try {
      await fetch("/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ everywhere }),
      });
    } catch {}
    window.location.assign("/sign-in?out=1");
  }
  return (
    <HStack vAlign="center" gap={2} wrap="wrap">
      <Text type="supporting" color="secondary" maxLines={1}>
        {me.email}
      </Text>
      <WhatsNew seen={me.newsSeen} />
      {me.owner ? <Button label="Accounts" href="/accounts" size="sm" variant="ghost" /> : null}
      <Button label="Sign out" size="sm" isDisabled={busy} clickAction={() => signOut(false)} />
      <Button
        label="Sign out everywhere"
        size="sm"
        variant="ghost"
        isDisabled={busy}
        tooltip="Ends your sign-in on every device"
        clickAction={() => signOut(true)}
      />
    </HStack>
  );
}
