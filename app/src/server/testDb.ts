// For tests only: a D1 stand-in on Node's built-in SQLite, with the real migrations applied.
// It covers what the sign-in code uses: prepare().bind().first()/all()/run() and batch(), and
// raw() (rows as arrays), which Drizzle's D1 driver reads selected columns with.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

type Value = string | number | null;

export function testDb(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }
  const statement = (sql: string, args: Value[]) => {
    const rows = () => sqlite.prepare(sql).all(...args) as Record<string, unknown>[];
    return {
      bind: (...next: Value[]) => statement(sql, next),
      all: async () => ({ results: rows(), success: true, meta: {} }),
      run: async () => ({ results: rows(), success: true, meta: {} }),
      first: async () => rows()[0] ?? null,
      raw: async () => {
        const prepared = sqlite.prepare(sql);
        prepared.setReturnArrays(true);
        return prepared.all(...args) as unknown as unknown[][];
      },
    };
  };
  const db = {
    exec: async (sql: string) => sqlite.exec(sql),
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: { all: () => Promise<unknown> }[]) => {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(await s.all());
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return db as unknown as D1Database;
}
