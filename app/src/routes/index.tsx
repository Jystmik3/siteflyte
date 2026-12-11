import { createFileRoute, useRouter } from "@tanstack/react-router";
import {
  BookOpen,
  List as ListIcon,
  Map as MapIcon,
  MapPinned,
  Settings2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Grid } from "@astryxdesign/core/Grid";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Heading, Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { AppShell } from "@/client/components/AppShell";
import { PageHeader } from "@/client/components/PageHeader";
import { SitesMap } from "@/client/components/SitesMap";
import { createSite, getSites } from "@/serverFunctions/sites";

export const Route = createFileRoute("/")({
  loader: () => getSites(),
  head: () => ({ meta: [{ title: "Your sites · SiteFlyte" }] }),
  component: Sites,
});

// Map or list, remembered per browser (storage can be off: then it's the map every time).
const VIEW_KEY = "siteflyte-home-view";
function useHomeView() {
  const [view, setView] = useState<"map" | "list">("map");
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === "list") setView("list");
    } catch {}
  }, []);
  const choose = (v: "map" | "list") => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  };
  return [view, choose] as const;
}

function Sites() {
  const { sites } = Route.useLoaderData();
  const [view, setView] = useHomeView();
  return (
    <AppShell wide={view === "map" && sites.length > 0}>
      <PageHeader
        title="Your sites"
        description="Orthomosaics, elevation, 3D and measurements, by flight date."
        actions={
          <Button
            label="Guide"
            href="/guide"
            size="sm"
            icon={<Icon icon={BookOpen} />}
          />
        }
      />
      {sites.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Icon icon={MapPinned} size="lg" color="secondary" />}
            title="No sites yet"
            description="Add your first site below, then upload a flight from its Manage page."
          />
        </Card>
      ) : (
        <>
          <HStack>
            <SegmentedControl
              label="Show sites as"
              value={view}
              onChange={(v) => setView(v as "map" | "list")}
            >
              <SegmentedControlItem
                value="map"
                label="Map"
                icon={<Icon icon={MapIcon} size="sm" />}
              />
              <SegmentedControlItem
                value="list"
                label="List"
                icon={<Icon icon={ListIcon} size="sm" />}
              />
            </SegmentedControl>
          </HStack>
          {view === "map" ? (
            <SitesMap sites={sites} />
          ) : (
            <Card padding={1}>
              <List hasDividers density="spacious">
                {sites.map((s) => (
                  <ListItem
                    key={s.code}
                    // Full-page viewer (a Worker redirect, not a router route).
                    href={`/sites/${s.code.toLowerCase()}`}
                    startContent={<Icon icon={MapPinned} color="accent" />}
                    label={
                      <HStack gap={2} vAlign="center">
                        <Text weight="medium">{s.name}</Text>
                        <Text type="code" color="secondary">
                          {s.code}
                        </Text>
                      </HStack>
                    }
                    description={
                      (s.closedAt ? "Closed · " : "") +
                      (s.client ? `${s.client} · ` : "") +
                      (s.flights === 0
                        ? "No flights published yet"
                        : `${s.flights} flight${s.flights === 1 ? "" : "s"} · latest ${s.latest}`)
                    }
                    endContent={
                      s.manage ? (
                        <Button
                          label="Manage"
                          href={`/manage/${s.code.toLowerCase()}`}
                          size="sm"
                          icon={<Icon icon={Settings2} />}
                        />
                      ) : undefined
                    }
                  />
                ))}
              </List>
            </Card>
          )}
        </>
      )}
      <NewSite />
    </AppShell>
  );
}

function NewSite() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <VStack gap={3}>
      <VStack gap={1}>
        <Heading level={2}>Add a site</Heading>
        <Text type="supporting" color="secondary">
          The code is 4 letters or digits, unique on this copy, and
          becomes part of the site's address.
        </Text>
      </VStack>
      <Card padding={4}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await createSite({ data: { code, name, client } });
              setCode("");
              setName("");
              setClient("");
              await router.invalidate();
            } catch (err) {
              setError(
                err instanceof Error ? err.message : "That didn't work.",
              );
            }
          }}
        >
          <VStack gap={4}>
            <Grid columns={{ minWidth: 160, max: 3 }} gap={3}>
              <TextInput
                label="Code"
                value={code}
                placeholder="DEMO"
                isRequired
                onChange={(v) => setCode(v.toUpperCase().slice(0, 4))}
              />
              <TextInput
                label="Site name"
                value={name}
                placeholder="Main Street grading"
                isRequired
                onChange={setName}
              />
              <TextInput
                label="Client"
                value={client}
                isOptional
                onChange={setClient}
              />
            </Grid>
            <HStack>
              <Button type="submit" variant="primary" label="Add site" />
            </HStack>
          </VStack>
        </form>
      </Card>
      {error && <Banner status="error" title={error} />}
    </VStack>
  );
}
