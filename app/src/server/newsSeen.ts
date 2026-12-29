import { latestNews } from "@/news";

/*
 * Which "What's new" notes (src/news.ts) a person has seen: users.news_seen, the newest id.
 * Null is someone who had an account before the notes existed: they have seen none. A first
 * sign-in sets it to the newest note (signin.ts), so a new person does not start with old news.
 */

/** The newest note this person has seen. No account row (the local development owner): all of them. */
export async function newsSeen(db: D1Database, userId: string): Promise<number> {
  try {
    const row = await db.prepare(`SELECT news_seen FROM users WHERE id = ?`).bind(userId).first<{ news_seen: number | null }>();
    return row ? (row.news_seen ?? 0) : latestNews();
  } catch (error) {
    // News must never get in the way of the page.
    console.error("What's new could not be read:", error instanceof Error ? error.message : "unknown error");
    return latestNews();
  }
}

/** Records that they have seen up to `id`: never backward, and never past the newest note. */
export async function markNewsSeen(db: D1Database, userId: string, id: number): Promise<void> {
  await db
    .prepare(`UPDATE users SET news_seen = MAX(COALESCE(news_seen, 0), ?) WHERE id = ?`)
    .bind(Math.min(id, latestNews()), userId)
    .run();
}
