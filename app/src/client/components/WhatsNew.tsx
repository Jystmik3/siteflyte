import { useLocation, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button as BarButton } from "@astryxdesign/core/Button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/client/components/ui/dialog";
import { Button } from "@/client/components/ui/button";
import { latestNews, NEWS, unseenNews, type NewsNote } from "@/news";
import { sawNews } from "@/serverFunctions/accounts";

const day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// Closed on this page load already: not again while moving between pages, even if saving failed.
let closed = false;

/**
 * "What's new" in the bar. It opens by itself on the home page when there are notes this person
 * has not seen; closing it in any way counts as seen. The button shows every note.
 */
export function WhatsNew({ seen }: { seen: number }) {
  const router = useRouter();
  const home = useLocation({ select: (l) => l.pathname === "/" });
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<NewsNote[]>([]);

  useEffect(() => {
    const unseen = unseenNews(seen);
    if (!home || closed || unseen.length === 0) return;
    setNotes(unseen);
    setOpen(true);
  }, [home, seen]);

  if (NEWS.length === 0) return null;

  async function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    closed = true;
    if (seen >= latestNews()) return;
    try {
      await sawNews({ data: { id: latestNews() } });
      await router.invalidate();
    } catch {} // shown again next time
  }

  return (
    <>
      <BarButton
        label="What's new"
        size="sm"
        variant="ghost"
        clickAction={() => {
          setNotes(unseenNews(0));
          setOpen(true);
        }}
      />
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>What's new in SiteFlyte</DialogTitle>
            <DialogDescription className="sr-only">Recent changes to SiteFlyte</DialogDescription>
          </DialogHeader>
          <ul className="space-y-4">
            {notes.map((n) => (
              <li key={n.id} className="space-y-1">
                <p className="font-medium">{n.title}</p>
                <p className="text-muted-foreground">{n.text}</p>
                <p className="text-xs text-muted-foreground">{day(n.date)}</p>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <DialogClose render={<Button />}>Got it</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
