import { createFileRoute, useRouter } from "@tanstack/react-router";
import {
  BookOpen,
  Eye,
  Globe,
  Link2,
  Map as MapIcon,
  PencilRuler,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Switch } from "@astryxdesign/core/Switch";
import { Heading, Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { AppShell } from "@/client/components/AppShell";
import { ClientLogoSection } from "@/client/components/ClientLogoSection";
import { CopyButton } from "@/client/components/CopyButton";
import { DatesSection } from "@/client/components/DatesSection";
import { OverlaysSection } from "@/client/components/OverlaysSection";
import { PageHeader } from "@/client/components/PageHeader";
import {
  closeSite,
  createShare,
  deleteShare,
  getSite,
  setShareEnabled,
} from "@/serverFunctions/sites";

// Times are stored in UTC. Show the date in one fixed zone (a per-copy setting later), rather than the
// browser's zone so the server render and the browser agree: "2026-11-19".
const denverDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Denver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function localDate(s: string) {
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : denverDate.format(d);
}

export const Route = createFileRoute("/manage/$code")({
  loader: ({ params }) => getSite({ data: { code: params.code } }),
  head: ({ loaderData }) => ({
    meta: [
      {
        title:
          loaderData && loaderData.found
            ? `Manage ${loaderData.site.name} · SiteFlyte`
            : "No site found · SiteFlyte",
      },
    ],
  }),
  component: SitePage,
});

function SitePage() {
  const data = Route.useLoaderData();
  if (!data.found || !data.manage) {
    return (
      <AppShell>
        <PageHeader
          title="No site found"
          description="Check the address."
        />
      </AppShell>
    );
  }
  const { site } = data;
  const code = site.code.toLowerCase();
  return (
    <AppShell
      nav={
        <HStack gap={2} vAlign="center">
          <Text color="secondary">/</Text>
          <Text weight="medium" maxLines={1}>
            {site.name}
          </Text>
          <Text type="code" color="secondary">
            {site.code}
          </Text>
        </HStack>
      }
    >
      <PageHeader
        title={`Manage ${site.name}`}
        description="Open a date to upload its flight, photos and videos. Share links, plans and the logo are for the whole site."
        actions={
          <>
            <Button
              label="Guide"
              href="/guide"
              size="sm"
              icon={<Icon icon={BookOpen} />}
            />
            <Button
              label="Open map"
              href={`/sites/${code}`}
              size="sm"
              variant="primary"
              icon={<Icon icon={MapIcon} />}
            />
          </>
        }
      />
      <ManagePanel code={site.code} data={data} />
    </AppShell>
  );
}

type Loaded = Extract<Awaited<ReturnType<typeof getSite>>, { found: true }>;

/** A titled block of the Manage page. */
function Block({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <VStack gap={3}>
      <VStack gap={1}>
        <Heading level={2}>{title}</Heading>
        {description ? (
          <Text type="supporting" color="secondary">
            {description}
          </Text>
        ) : null}
      </VStack>
      {children}
    </VStack>
  );
}

type ShareMode = "view" | "edit" | "public";
const MODE_LABEL: Record<ShareMode, string> = {
  edit: "Can mark up",
  view: "View only",
  public: "Public",
};

function ManagePanel({ code, data }: { code: string; data: Loaded }) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("");
  const [mode, setMode] = useState<ShareMode>("view");
  const [newLink, setNewLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
      await router.invalidate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  }
  return (
    <VStack gap={8}>
      {error && <Banner status="error" title={error} />}
      {data.site.closedAt && (
        <Banner
          status="warning"
          title={`This site was closed on ${localDate(data.site.closedAt)}.`}
          description="It stays online for your team and for share links, and it is read-only: no flight, photo, video, plan or logo can be added, changed or deleted until an owner reopens it."
        />
      )}

      <DatesSection code={code} flights={data.flights} />

      <Block
        title="Share links"
        description="No sign-in needed. “Can mark up” links (for example the superintendent’s team) save measurements everyone sees; “View only” links (for example subcontractors) see them and measure in their own browser; “Public” links show only the maps, photos and videos. Turn a link off and it stops working at once."
      >
        {newLink && (
          <Banner
            status="success"
            title="New link (shown once)"
            description={
              <Text type="code" wordBreak="break-all">
                {newLink}
              </Text>
            }
            endContent={
              <CopyButton value={newLink} successMessage="Copied the link." />
            }
          />
        )}
        <Card padding={1}>
          <List hasDividers>
            {data.shares.length === 0 && (
              <ListItem label={<Text color="secondary">No links yet</Text>} />
            )}
            {data.shares.map((s) => (
              <ListItem
                key={s.id}
                startContent={<Icon icon={Link2} color="secondary" />}
                label={
                  <HStack gap={2} vAlign="center">
                    <Text weight="medium" maxLines={1}>
                      {s.label}
                    </Text>
                    <Text type="supporting" color="secondary">
                      {MODE_LABEL[s.mode]}
                    </Text>
                  </HStack>
                }
                description={
                  (s.expiresAt ? `Expires ${localDate(s.expiresAt)}` : "No expiry") +
                  " · " +
                  (s.lastUsedAt ? `last used ${localDate(s.lastUsedAt)}` : "never used")
                }
                endContent={
                  <HStack gap={2} vAlign="center">
                    <Switch
                      label={s.enabled ? "On" : "Off"}
                      size="sm"
                      value={s.enabled}
                      changeAction={(on) =>
                        run(() => setShareEnabled({ data: { id: s.id, enabled: on } }))
                      }
                    />
                    <IconButton
                      label={`Delete ${s.label}`}
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={Trash2} />}
                      clickAction={() => run(() => deleteShare({ data: { id: s.id } }))}
                    />
                  </HStack>
                }
              />
            ))}
          </List>
        </Card>
        <Card padding={4}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const { path } = await createShare({
                  data: {
                    code,
                    label,
                    mode,
                    days: days ? Number(days) : undefined,
                  },
                });
                setNewLink(new URL(path, location.origin).toString());
                setLabel("");
                setDays("");
                setMode("view");
              });
            }}
          >
            <VStack gap={3}>
              <Heading level={3}>New share link</Heading>
              <TextInput
                label="Label"
                value={label}
                placeholder="GC superintendent"
                isRequired
                onChange={setLabel}
              />
              <SegmentedControl
                label="What the link can do"
                value={mode}
                onChange={(v) => setMode(v as ShareMode)}
              >
                <SegmentedControlItem
                  value="view"
                  label="View only"
                  icon={<Icon icon={Eye} size="sm" />}
                />
                <SegmentedControlItem
                  value="edit"
                  label="Can mark up"
                  icon={<Icon icon={PencilRuler} size="sm" />}
                />
                <SegmentedControlItem
                  value="public"
                  label="Public"
                  icon={<Icon icon={Globe} size="sm" />}
                />
              </SegmentedControl>
              {mode === "public" && (
                <Banner
                  status="warning"
                  title="Anyone who gets this link can see this site"
                  description="It shows the maps, 3D views, photos and videos for every date, with no sign-in, and it can be passed on. It leaves out markups, plans and the measuring tools. Set an expiry if you can, and turn the link off when it is no longer needed."
                />
              )}
              <HStack gap={2} vAlign="end" wrap="wrap">
                <TextInput
                  label="Expires in days"
                  isOptional
                  inputMode="numeric"
                  value={days}
                  onChange={(v) => setDays(v.replace(/\D/g, "").replace(/^0+/, ""))}
                  width={200}
                />
                <Button type="submit" variant="primary" label="Create link" />
              </HStack>
            </VStack>
          </form>
        </Card>
      </Block>

      <OverlaysSection code={code} />

      <ClientLogoSection code={code} />

      {data.owner && (
        <Block
          title={data.site.closedAt ? "Reopen this site" : "Close this site"}
          description={
            data.site.closedAt
              ? "Reopening lets you add flights, photos, videos and plans again. The site counts as an active site again."
              : "For a site whose work is finished. It stays online, and every share link keeps working, but nothing can be added or changed. You can reopen it at any time."
          }
        >
          <HStack>
            <Button
              label={data.site.closedAt ? "Reopen site" : "Close site"}
              clickAction={() => {
                const closed = !data.site.closedAt;
                if (
                  closed &&
                  !window.confirm(
                    `Close ${data.site.name}? It stays online and read-only until you reopen it.`,
                  )
                )
                  return;
                void run(() => closeSite({ data: { code, closed } }));
              }}
            />
          </HStack>
        </Block>
      )}
    </VStack>
  );
}
