import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, Map as MapIcon } from "lucide-react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Layout";
import { Text } from "@astryxdesign/core/Text";
import { AppShell } from "@/client/components/AppShell";
import { FlightsSection } from "@/client/components/FlightsSection";
import { PageHeader } from "@/client/components/PageHeader";
import { PanoramasSection } from "@/client/components/PanoramasSection";
import { dayOfKey, isDay, isFlightKey, localDate, longDate } from "@/client/lib/dates";
import { getSite } from "@/serverFunctions/sites";

/*
 * One date of a site: that day's flight, photos, 360° panoramas and videos, and nothing
 * else. Everything uploaded here is filed under this date. Things that belong to the whole
 * site (share links, plan overlays, the client logo) stay on the site's Manage page.
 */

export const Route = createFileRoute("/manage/$code_/$dir")({
  loader: ({ params }) => getSite({ data: { code: params.code } }),
  head: ({ loaderData, params }) => ({
    meta: [
      {
        title:
          loaderData && loaderData.found && isDay(params.dir)
            ? `${longDate(params.dir)} · ${loaderData.site.name} · SiteFlyte`
            : "No date found · SiteFlyte",
      },
    ],
  }),
  component: DatePage,
});

function DatePage() {
  const data = Route.useLoaderData();
  const { dir } = Route.useParams();
  if (!data.found || !data.manage || !isDay(dir)) {
    return (
      <AppShell>
        <PageHeader title="No date found" description="Check the address." />
      </AppShell>
    );
  }
  const { site } = data;
  const code = site.code.toLowerCase();
  const onDay = (k: string) => isFlightKey(k) && dayOfKey(k) === dir;
  const flight = data.flights.find((f) => onDay(f.dir));
  const deleted = data.trash.filter((t) => onDay(t.dir));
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
          <Text color="secondary">/</Text>
          <Text weight="medium">{longDate(dir)}</Text>
        </HStack>
      }
    >
      <PageHeader
        title={`${longDate(dir)} · ${site.name}`}
        description={
          site.closedAt
            ? "This date's flights, photos, 360° panoramas and videos."
            : "This date's flights, photos, 360° panoramas and videos. Everything uploaded here is filed under this date."
        }
        actions={
          <>
            <Button label="All dates" href={`/manage/${code}`} size="sm" icon={<Icon icon={ArrowLeft} />} />
            {flight && (
              <Button
                label="Open map"
                href={`/sites/${code}#${flight.dir}`}
                size="sm"
                variant="primary"
                icon={<Icon icon={MapIcon} />}
              />
            )}
          </>
        }
      />
      <VStack gap={8}>
        {site.closedAt && (
          <Banner
            status="warning"
            title={`This site was closed on ${localDate(site.closedAt)}.`}
            description="It is read-only: nothing on this date can be added, changed or deleted until an owner reopens it on the site's Manage page."
          />
        )}
        {deleted.length > 0 && !site.closedAt && (
          <Banner
            status="warning"
            title={deleted.length === 1 ? "A flight of this date was deleted" : `${deleted.length} flights of this date were deleted`}
            description={`An owner can restore ${deleted.length === 1 ? "it" : "them"} for ${Math.min(...deleted.map((d) => d.daysLeft))} more ${Math.min(...deleted.map((d) => d.daysLeft)) === 1 ? "day" : "days"} under "Recently deleted" on the site's Manage page. A new upload here is added as another flight.`}
          />
        )}
        {!flight && deleted.length === 0 && !site.closedAt && (
          <Banner
            status="info"
            title="This date has no flight yet"
            description="A flight is optional. Photos, panoramas and videos show on the map where they were taken, and clients see them as soon as they are uploaded."
          />
        )}
        <FlightsSection code={code} flights={data.flights} only={dir} closed={!!site.closedAt} />
        <PanoramasSection
          code={code}
          flights={data.flights}
          only={dir}
          closed={!!site.closedAt}
          videoTrim={data.videoTrim}
          videoNoPath={data.videoNoPath}
          center={data.center}
        />
      </VStack>
    </AppShell>
  );
}
