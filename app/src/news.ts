/*
 * "What's new": short notes shown once to each signed-in person when they next open the home
 * page after an update, and kept under "What's new" in the bar. Clients on share links never
 * see them.
 *
 * To announce something, add a note at the END with the next id. Only for changes people will
 * notice: no fixes, no internal work. Never renumber or remove an id: users.news_seen holds the
 * newest one a person has seen.
 */
export type NewsNote = {
  id: number;
  /** The day it shipped (Mountain time), yyyy-mm-dd. */
  date: string;
  title: string;
  text: string;
};

export const NEWS: NewsNote[] = [
  {
    id: 1,
    date: "2026-12-28",
    title: "Dates with only photos or videos now show on the map",
    text: "You no longer need a map export. Upload photos, 360° panoramas or videos that have location data, and the date appears with each one pinned where it was taken. Share links show it too.",
  },
];

export const latestNews = (notes: NewsNote[] = NEWS): number => notes.at(-1)?.id ?? 0;

/** The notes after the newest one seen, newest first. */
export const unseenNews = (seen: number, notes: NewsNote[] = NEWS): NewsNote[] =>
  notes.filter((n) => n.id > seen).reverse();
