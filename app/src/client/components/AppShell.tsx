import type { ReactNode } from "react";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Layout";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
} from "@astryxdesign/core/Layout";
import { Text } from "@astryxdesign/core/Text";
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
              <ThemePreferenceRadio />
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent role="main" padding={6}>
            <VStack gap={wide ? 4 : 8} paddingBlockEnd={wide ? 6 : 10}>
              {children}
            </VStack>
          </LayoutContent>
        }
      />
    </div>
  );
}
