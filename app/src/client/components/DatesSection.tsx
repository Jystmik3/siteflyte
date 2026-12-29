import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarPlus, ChevronRight } from "lucide-react";
import { Heading, Text } from "@astryxdesign/core/Text";
import { useEffect, useState } from "react";
import { Button } from "@/client/components/ui/button";
import { Input } from "@/client/components/ui/input";
import { type DayJob, type DayMedia, dayOf, daySummary, longDate, ownLabel, siteDays } from "@/client/lib/dates";

/*
 * Manage page: the site's dates. Each date has its own page (routes/manage.$code_.$dir.tsx)
 * where that date's flight, photos, panoramas and videos are uploaded, so nothing lands
 * under the wrong date. A date appears here once it has anything; "Add a date" opens the
 * page for a new one.
 */

type Flight = { dir: string; date: string; label: string; layers: string[] };

/** closed: the site is closed, so no date can be added; the dates there are still open to look at. */
export function DatesSection({ code, flights, closed = false }: { code: string; flights: Flight[]; closed?: boolean }) {
  const navigate = useNavigate();
  const data = `/data/${code.toLowerCase()}`;
  const [media, setMedia] = useState<DayMedia[]>([]);
  const [jobs, setJobs] = useState<DayJob[]>([]);
  const [date, setDate] = useState("");

  useEffect(() => {
    let live = true;
    const read = async <T,>(url: string, key: string): Promise<T[]> => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        return res.ok ? (((await res.json()) as Record<string, T[]>)[key] ?? []) : [];
      } catch {
        return [];
      }
    };
    void Promise.all([read<DayMedia>(`${data}/panoramas`, "panoramas"), read<DayJob>(`${data}/flights/jobs`, "jobs")]).then(
      ([m, j]) => {
        if (!live) return;
        setMedia(m);
        setJobs(j);
      },
    );
    return () => {
      live = false;
    };
  }, [data]);

  const days = siteDays(flights, media, jobs);
  const picked = dayOf(date);
  const open = (dir: string) => void navigate({ to: "/manage/$code/$dir", params: { code: code.toLowerCase(), dir } });

  return (
    <section className="space-y-3">
      <Heading level={2}>Dates</Heading>
      <Text type="supporting" color="secondary">
        Each date has its own page for that day&apos;s flight, photos, 360° panoramas and videos.{" "}
        {closed ? "Open a date to see what is on it." : "Open a date to add to it or change it."} Clients see a date
        once it has a flight, a photo or a video.
      </Text>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {days.length === 0 && (
          <li className="px-3 py-2 text-muted-foreground">{closed ? "No dates" : "No dates yet. Add the first one below."}</li>
        )}
        {days.map((d) => (
          <li key={d.dir}>
            <Link
              to="/manage/$code/$dir"
              params={{ code: code.toLowerCase(), dir: d.dir }}
              className="flex items-center gap-3 px-3 py-2 hover:bg-muted"
            >
              <div className="min-w-0 flex-1">
                <span className="font-medium">{longDate(d.dir)}</span>
                {d.flights.some((f) => ownLabel(f.label)) && (
                  <span> · {d.flights.map((f) => ownLabel(f.label)).filter(Boolean).join(", ")}</span>
                )}
                <p className="text-xs text-muted-foreground">
                  {daySummary(d)}
                  {d.flights.length === 0 && d.photos + d.panos + d.videos > 0 && " · no map"}
                </p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      {!closed && (
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (picked) open(picked);
        }}
      >
        <label className="space-y-1">
          <span className="text-xs font-medium">Add a date</span>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <Button size="sm" type="submit" disabled={!picked}>
          <CalendarPlus /> Open this date
        </Button>
      </form>
      )}
    </section>
  );
}
