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
import { useConfirm } from "@/client/components/useConfirm";
import { ClientLogoSection } from "@/client/components/ClientLogoSection";
import { CopyButton } from "@/client/components/CopyButton";
import { DatesSection } from "@/client/components/DatesSection";
import { OverlaysSection } from "@/client/components/OverlaysSection";
import { ProjectCoordsSection } from "@/client/components/ProjectCoordsSection";
import { PageHeader } from "@/client/components/PageHeader";
import { keyDate, localDate } from "@/client/lib/dates";
import {
  closeSite,
  createShare,
  deleteShare,
  getSite,
  purgeDeletedFlight,
  purgeDeletedItem,
  removeSite,
  resetCoordinateSystem,
  restoreDeletedFlight,
  restoreDeletedItem,
  setShareEnabled,
} from "@/serverFunctions/sites";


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
        description={
          site.closedAt
            ? "This site is closed and read-only. Open a date to see what is on it. Share links work as before."
            : "Open a date to upload its flight, photos and videos. Share links, plans and the logo are for the whole site."
        }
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

/** "flights, 3 plans and 1 photo, panorama or video" */
const listWords = (list: string[]) =>
  list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? "");

type ShareMode = "view" | "edit" | "public";
// How long a new link lasts. "never" is sent as such, so the server can tell it from a
// request that did not say (which gets one year).
type ShareLife = "30" | "90" | "365" | "never";
/** "Expires 2027-12-12", "Expired 2026-11-01" or "No expiry". */
function expiryText(expiresAt: string | null) {
  if (!expiresAt) return "No expiry";
  return `${Date.parse(expiresAt) < Date.now() ? "Expired" : "Expires"} ${localDate(expiresAt)}`;
}
const MODE_LABEL: Record<ShareMode, string> = {
  edit: "Can mark up",
  view: "View only",
  public: "Public",
};

function ManagePanel({ code, data }: { code: string; data: Loaded }) {
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [label, setLabel] = useState("");
  const [life, setLife] = useState<ShareLife>("365");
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
      {confirmDialog}
      {error && <Banner status="error" title={error} />}
      {data.site.closedAt && (
        <Banner
          status="warning"
          title={`This site was closed on ${localDate(data.site.closedAt)}.`}
          description="It stays online for your team and for share links, and it is read-only: no flight, photo, video, plan or logo can be added, changed or deleted until an owner reopens it."
        />
      )}

      <DatesSection code={code} flights={data.flights} closed={!!data.site.closedAt} />

      {data.trash.length + data.deletedItems.length > 0 && (
        <Block
          title="Recently deleted"
          description={
            "A deleted flight, photo, panorama, video, plan or markup can be restored for 30 days; after that it is removed for good." +
            (data.owner ? "" : " An owner can restore these.") +
            (data.site.closedAt ? " While the site is closed, only markups can be restored." : "")
          }
        >
          {data.deletedItems.length > 0 && (
            <Card padding={1}>
              <List hasDividers>
                {data.deletedItems.map((t) => (
                  <ListItem
                    key={`${t.source}-${t.id}`}
                    startContent={<Icon icon={Trash2} color="secondary" />}
                    label={
                      <Text weight="medium" maxLines={1}>
                        {t.what}
                        {t.name ? ` · ${t.name}` : ""}
                      </Text>
                    }
                    description={
                      `Deleted ${localDate(t.deletedAt)}${t.deletedBy ? ` by ${t.deletedBy}` : ""} · ` +
                      (t.daysLeft === 0
                        ? "removed at the next daily clean-up"
                        : `${t.daysLeft} ${t.daysLeft === 1 ? "day" : "days"} left`)
                    }
                    endContent={
                      data.owner && (!data.site.closedAt || t.source === "markup") ? (
                        <HStack gap={2} vAlign="center">
                          <Button
                            label="Restore"
                            size="sm"
                            clickAction={() =>
                              run(() => restoreDeletedItem({ data: { code, id: t.id, source: t.source } }))
                            }
                          />
                          <Button
                            label="Delete permanently"
                            size="sm"
                            clickAction={() =>
                              void (async () => {
                                const yes = await ask({
                                  title: `Delete ${t.source === "markup" ? t.what : t.what.toLowerCase()}${t.name ? ` "${t.name}"` : ""} permanently?`,
                                  description:
                                    (t.source === "markup" ? "It is removed now." : "It and its files are removed now.") +
                                    " This can't be undone.",
                                  confirmLabel: "Delete permanently",
                                  destructive: true,
                                });
                                if (yes)
                                  await run(() => purgeDeletedItem({ data: { code, id: t.id, source: t.source } }));
                              })()
                            }
                          />
                        </HStack>
                      ) : undefined
                    }
                  />
                ))}
              </List>
            </Card>
          )}
          {data.trash.length > 0 && (
          <Card padding={1}>
            <List hasDividers>
              {data.trash.map((t) => (
                <ListItem
                  key={t.id}
                  startContent={<Icon icon={Trash2} color="secondary" />}
                  label={
                    <Text weight="medium" maxLines={1}>
                      {keyDate(t.dir)}
                      {t.label ? ` · ${t.label}` : ""}
                    </Text>
                  }
                  description={
                    `Deleted ${localDate(t.deletedAt)} by ${t.deletedBy} · ` +
                    (t.daysLeft === 0
                      ? "removed at the next daily clean-up"
                      : `${t.daysLeft} ${t.daysLeft === 1 ? "day" : "days"} left`)
                  }
                  endContent={
                    data.owner && !data.site.closedAt ? (
                      <HStack gap={2} vAlign="center">
                        <Button
                          label="Restore"
                          size="sm"
                          clickAction={() => run(() => restoreDeletedFlight({ data: { code, id: t.id } }))}
                        />
                        <Button
                          label="Delete permanently"
                          size="sm"
                          clickAction={() =>
                            void (async () => {
                            const yes = await ask({
                              title: `Delete the ${keyDate(t.dir)} flight permanently?`,
                              description: "Its files are removed now. This can't be undone.",
                              confirmLabel: "Delete permanently",
                              destructive: true,
                            });
                            if (yes) await run(() => purgeDeletedFlight({ data: { code, id: t.id } }));
                            })()
                          }
                        />
                      </HStack>
                    ) : undefined
                  }
                />
              ))}
            </List>
          </Card>
          )}
        </Block>
      )}

      <Block
        title="Share links"
        description={`No sign-in needed. “Can mark up” links (for example the superintendent’s team) save measurements everyone sees; “View only” links (for example subcontractors) see them and measure in their own browser; “Public” links show only the maps, photos and videos. ${data.trial ? "During your free trial, a new link works for 30 days." : "A new link lasts one year unless you choose otherwise."} Turn a link off and it stops working at once.`}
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
                  expiryText(s.expiresAt) +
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
                    days: data.trial ? 30 : life === "never" ? "never" : Number(life),
                  },
                });
                setNewLink(new URL(path, location.origin).toString());
                setLabel("");
                setLife("365");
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
                  description="It shows the maps, 3D views, photos and videos for every date, with no sign-in, and it can be passed on. It leaves out markups, plans and the measuring tools. Give it the shortest life that works, and turn the link off when it is no longer needed."
                />
              )}
              <SegmentedControl
                label="How long the link works"
                value={data.trial ? "30" : life}
                onChange={(v) => setLife(v as ShareLife)}
              >
                <SegmentedControlItem value="30" label="30 days" />
                {!data.trial && <SegmentedControlItem value="90" label="90 days" />}
                {!data.trial && <SegmentedControlItem value="365" label="1 year" />}
                {!data.trial && <SegmentedControlItem value="never" label="No expiry" />}
              </SegmentedControl>
              {data.trial && (
                <Text type="supporting" color="secondary">
                  Links made during your free trial work for 30 days. Longer links are available with monthly billing.
                </Text>
              )}
              {!data.trial && life === "never" && (
                <Text type="supporting" color="secondary">
                  This link will work until someone turns it off or deletes it.
                </Text>
              )}
              <HStack>
                <Button type="submit" variant="primary" label="Create link" />
              </HStack>
            </VStack>
          </form>
        </Card>
      </Block>

      <OverlaysSection code={code} closed={!!data.site.closedAt} crs={data.crs} />

      <ProjectCoordsSection code={code} closed={!!data.site.closedAt} crs={data.crs} />

      <ClientLogoSection code={code} closed={!!data.site.closedAt} />

      {data.owner && data.crs?.canReset && (
        <Block
          title="Coordinate system"
          description={`This site's coordinate system is ${data.crs.name}${data.crs.name === data.crs.code ? "" : ` (${data.crs.code})`}. The first flight set it, and every flight must match it. The site has no flights now, so you can reset it if that first upload was in the wrong system; the next flight uploaded sets it again.`}
        >
          <HStack>
            <Button
              label="Reset coordinate system"
              clickAction={() =>
                void (async () => {
                const crs = data.crs;
                if (!crs) return;
                const yes = await ask({
                  title: `Reset the coordinate system of ${data.site.name}?`,
                  description: `It is now ${crs.name}${crs.name === crs.code ? "" : ` (${crs.code})`}. The next flight you upload sets it again.`,
                  confirmLabel: "Reset",
                });
                if (yes) await run(() => resetCoordinateSystem({ data: { code } }));
                })()
              }
            />
          </HStack>
        </Block>
      )}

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
              clickAction={() =>
                void (async () => {
                const closed = !data.site.closedAt;
                if (closed) {
                  const yes = await ask({
                    title: `Close ${data.site.name}?`,
                    description: "It stays online and read-only until you reopen it.",
                    confirmLabel: "Close site",
                  });
                  if (!yes) return;
                }
                await run(() => closeSite({ data: { code, closed } }));
                })()
              }
            />
          </HStack>
        </Block>
      )}

      {data.removeBlockers && (
        <Block
          title="Remove this site"
          description={
            data.removeBlockers.length > 0
              ? `Only an empty site can be removed. This one still has ${listWords(data.removeBlockers)}. Delete what is on it first, or close the site to keep it online and read-only.`
              : "For a site added by mistake or no longer needed. The site is empty, so it can be removed for good."
          }
        >
          {data.removeBlockers.length === 0 && (
            <HStack>
              <Button
                label="Remove site"
                variant="destructive"
                clickAction={() =>
                  void (async () => {
                    const trashed = data.trash.length + data.deletedItems.length;
                    const yes = await ask({
                      title: `Remove ${data.site.name} (${code}) for good?`,
                      description:
                        "Its share links stop working, and its markups and logo are deleted" +
                        (trashed > 0
                          ? `, along with the ${trashed === 1 ? "item" : `${trashed} items`} in Recently deleted`
                          : "") +
                        ". This can't be undone.",
                      confirmLabel: "Remove site",
                      destructive: true,
                    });
                    if (!yes) return;
                    setError(null);
                    try {
                      await removeSite({ data: { code } });
                      await router.navigate({ to: "/" });
                    } catch (e) {
                      setError(e instanceof Error ? e.message : "That didn't work.");
                      window.scrollTo({ top: 0 });
                    }
                  })()
                }
              />
            </HStack>
          )}
        </Block>
      )}
    </VStack>
  );
}
