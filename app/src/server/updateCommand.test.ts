// The update command's decisions (scripts/update-lib.mjs): its state file, what it deploys and
// in which order, and the check of what the copy answers afterwards.
import { describe, expect, it } from "vitest";
import {
  converterPlan,
  deployOrder,
  mark,
  newestMigration,
  parseHealth,
  parseState,
  parseVersion,
  releaseProblems,
  startState,
  statePath,
  stateText,
  uncommittedProblem,
  type UpdateState,
} from "../../scripts/update-lib.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const at = new Date("2026-12-12T17:00:00Z");

describe("the state file", () => {
  it("sits next to the copy's config, under a name git ignores", () => {
    expect(statePath("wrangler.acme.jsonc")).toBe("wrangler.acme.update.json");
  });

  it("round-trips, and ignores what it doesn't know", () => {
    let s = startState(null, { revision: A, protocol: 2 });
    s = mark(s, "build", "done", at);
    const back = parseState(stateText(s))!;
    expect(back).toMatchObject({
      revision: A,
      protocol: 2,
      build: "done",
      app: null,
      updatedAt: at.toISOString(),
    });
    expect(stateText(s)).not.toContain("resumed");
    expect(
      parseState('{"revision":"x","app":"weird","protocol":"2"}'),
    ).toMatchObject({ app: null, protocol: null });
    expect(parseState("not json")).toBeNull();
    expect(parseState("{}")).toBeNull();
  });

  it("starts fresh for a first update", () => {
    expect(startState(null, { revision: A, protocol: 2 })).toMatchObject({
      revision: A,
      build: null,
      migrations: null,
      app: null,
      converter: null,
      check: null,
      resumed: false,
    });
  });

  it("resumes an update of the same revision that stopped part way, keeping what is done", () => {
    let prev = startState(null, { revision: A, protocol: 2 });
    prev = mark(
      mark(mark(prev, "build", "done"), "migrations", "done"),
      "app",
      "done",
    );
    prev = mark(prev, "converter", "failed");
    const next = startState(prev, { revision: A, protocol: 2 });
    expect(next).toMatchObject({
      resumed: true,
      app: "done",
      converter: "failed",
    });
  });

  it("keeps a failed or skipped converter owed when a later update brings new code", () => {
    for (const outcome of ["failed", "owed"] as const) {
      const prev = mark(
        startState(null, { revision: A, protocol: 2 }),
        "converter",
        outcome,
      );
      expect(startState(prev, { revision: B, protocol: 2 })).toMatchObject({
        revision: B,
        app: null,
        converter: "owed",
        resumed: false,
      });
    }
  });

  it("keeps a converter owed even when the rerun brings nothing new, once the earlier update finished", () => {
    let prev = mark(
      startState(null, { revision: A, protocol: 2 }),
      "converter",
      "owed",
    );
    prev = mark(mark(prev, "app", "done"), "check", "done");
    expect(startState(prev, { revision: A, protocol: 2 })).toMatchObject({
      resumed: false,
      converter: "owed",
    });
  });

  it("starts over after a finished update, and after a failed check deploys its converter again", () => {
    let done = startState(null, { revision: A, protocol: 2 });
    done = mark(
      mark(mark(done, "app", "done"), "converter", "done"),
      "check",
      "done",
    );
    expect(startState(done, { revision: A, protocol: 2 })).toMatchObject({
      resumed: false,
      app: null,
      converter: null,
    });
    const checkFailed = mark(done, "check", "failed");
    expect(startState(checkFailed, { revision: A, protocol: 2 })).toMatchObject(
      {
        resumed: false,
        app: null,
        converter: "owed",
      },
    );
  });
});

describe("converterPlan", () => {
  const fresh = startState(null, { revision: A, protocol: 2 });
  const current = { revision: A, protocol: 2 };
  const base = {
    hasConverter: true,
    flag: null,
    changed: false,
    state: fresh,
    converter: current,
    protocol: 2,
  } as const;

  it("leaves an up-to-date converter alone", () => {
    expect(converterPlan(base)).toEqual({
      deploy: false,
      reasons: [],
      warning: null,
    });
  });

  it("deploys it when asked, when its code changed, when it is owed, and when its protocol differs or is unknown", () => {
    expect(converterPlan({ ...base, flag: "on" }).deploy).toBe(true);
    expect(converterPlan({ ...base, changed: true }).deploy).toBe(true);
    expect(
      converterPlan({ ...base, state: mark(fresh, "converter", "owed") })
        .reasons,
    ).toEqual([expect.stringMatching(/earlier update/)]);
    expect(
      converterPlan({ ...base, converter: { revision: B, protocol: 1 } })
        .reasons,
    ).toEqual([expect.stringMatching(/protocol 1/)]);
    expect(converterPlan({ ...base, converter: null }).deploy).toBe(true);
  });

  it("with --no-converter, deploys nothing but warns, louder when the protocol differs", () => {
    const quiet = converterPlan({ ...base, flag: "off" });
    expect(quiet).toEqual({ deploy: false, reasons: [], warning: null });
    const changed = converterPlan({ ...base, flag: "off", changed: true });
    expect(changed.deploy).toBe(false);
    expect(changed.warning).toMatch(/--no-converter/);
    expect(changed.warning).not.toMatch(/protocol differs/);
    const older = converterPlan({
      ...base,
      flag: "off",
      converter: { revision: B, protocol: 1 },
    });
    expect(older.warning).toMatch(/protocol differs.*--converter/);
  });

  it("does nothing for a copy without a converter of its own", () => {
    expect(
      converterPlan({ ...base, hasConverter: false, flag: "on" }).deploy,
    ).toBe(false);
  });
});

describe("deployOrder", () => {
  it("puts the converter first when the protocol does not change", () => {
    expect(deployOrder({ deployed: 2, protocol: 2, converter: true })).toEqual({
      order: ["converter", "app"],
      explain: null,
    });
  });

  it("deploys the app and then the converter, and says why, when the protocol changes or is unknown", () => {
    for (const deployed of [1, null]) {
      const plan = deployOrder({ deployed, protocol: 2, converter: true });
      expect(plan.order).toEqual(["app", "converter"]);
      expect(plan.explain).toMatch(/protocol changes/);
    }
  });

  it("is only the app when the converter is not deployed", () => {
    expect(
      deployOrder({ deployed: 1, protocol: 2, converter: false }).order,
    ).toEqual(["app"]);
  });
});

describe("reading /health and /version", () => {
  it("reads the new health answer", () => {
    expect(
      parseHealth(
        200,
        JSON.stringify({
          ok: true,
          revision: A,
          protocol: 2,
          migrations: "0015_x.sql",
        }),
      ),
    ).toEqual({
      ok: true,
      revision: A,
      protocol: 2,
      migrations: "0015_x.sql",
    });
  });

  it("reads an older copy's bare { ok: true } with what it doesn't say as null", () => {
    expect(parseHealth(200, '{"ok":true}')).toEqual({
      ok: true,
      revision: null,
      protocol: null,
      migrations: null,
    });
  });

  it("is not ok for an error, a page or ok: false", () => {
    expect(parseHealth(500, "Something went wrong.")).toEqual({
      ok: false,
      problem: "answered 500",
    });
    expect(parseHealth(200, "<html>")).toEqual({
      ok: false,
      problem: "did not answer JSON",
    });
    expect(parseHealth(200, '{"ok":false}').ok).toBe(false);
  });

  it("reads the converter's version, and null from an older converter", () => {
    expect(
      parseVersion(200, JSON.stringify({ revision: A, protocol: 2 })),
    ).toEqual({ revision: A, protocol: 2 });
    expect(parseVersion(404, "Not found")).toBeNull();
    expect(parseVersion(200, '{"revision":"x"}')).toBeNull();
  });
});

describe("releaseProblems", () => {
  const good = {
    ok: true as const,
    revision: A,
    protocol: 2,
    migrations: "0015_x.sql",
  };
  const base = {
    health: good,
    converter: { revision: A, protocol: 2 },
    revision: A,
    protocol: 2,
    migration: "0015_x.sql",
    converterDeployed: true,
  };

  it("is empty when both sides answer what was deployed", () => {
    expect(releaseProblems(base)).toEqual([]);
    // The converter's revision only matters when this update deployed it.
    expect(
      releaseProblems({
        ...base,
        converter: { revision: B, protocol: 2 },
        converterDeployed: false,
      }),
    ).toEqual([]);
    // A local build with changes is the same commit for the converter, which GitHub built.
    expect(
      releaseProblems({
        ...base,
        revision: `${A}+changes`,
        health: { ...good, revision: `${A}+changes` },
      }),
    ).toEqual([]);
  });

  it("names every mismatch", () => {
    const problems = releaseProblems({
      ...base,
      health: { ok: true, revision: B, protocol: 1, migrations: "0014_y.sql" },
      converter: { revision: B, protocol: 1 },
    });
    expect(problems).toEqual([
      expect.stringMatching(/app answers revision b+/),
      expect.stringMatching(/protocol 1, expected 2/),
      expect.stringMatching(/newest migration is 0014_y.sql/),
      expect.stringMatching(/converter is on protocol 1.*--converter/),
      expect.stringMatching(/converter answers revision b+/),
    ]);
  });

  it("fails when health is not ok, or the converter is too old to answer", () => {
    expect(
      releaseProblems({
        ...base,
        health: { ok: false, problem: "answered 500" },
      }),
    ).toEqual([expect.stringMatching(/does not answer ok \(answered 500\)/)]);
    expect(releaseProblems({ ...base, health: null })).toHaveLength(1);
    expect(releaseProblems({ ...base, converter: null })).toEqual([
      expect.stringMatching(/does not answer \/version/),
    ]);
  });

  it("skips the converter for a copy without one", () => {
    expect(releaseProblems({ ...base, converter: undefined })).toEqual([]);
  });
});

describe("newestMigration", () => {
  it("is the last numbered .sql file", () => {
    expect(
      newestMigration([
        "meta",
        "0001_b.sql",
        "0015_job_activity.sql",
        "0002_c.sql",
      ]),
    ).toBe("0015_job_activity.sql");
    expect(newestMigration(["meta"])).toBeNull();
  });
});

// Type check only: the state type accepts what startState returns.
const _typed: UpdateState = startState(null, { revision: A, protocol: 2 });
void _typed;

describe("uncommittedProblem", () => {
  it("lets a clean tree deploy", () => {
    expect(uncommittedProblem("")).toBeNull();
    expect(uncommittedProblem("\n")).toBeNull();
  });
  it("stops on a changed or staged tracked file anywhere", () => {
    const p = uncommittedProblem(" M app/src/server/share.ts\nM  README.md\n");
    expect(p).toContain("app/src/server/share.ts");
    expect(p).toContain("README.md");
    expect(p).toContain("--allow-changes");
  });
  it("stops on a new file in app, viewer or converter, but not in docs", () => {
    expect(uncommittedProblem("?? viewer/new.js\n")).toContain("viewer/new.js");
    expect(uncommittedProblem("?? docs/notes.md\n?? scratch.txt\n")).toBeNull();
  });
  it("ignores git's warnings mixed into the output", () => {
    const out = "warning: in the working copy of 'viewer/a.js', CRLF will be replaced by LF\n";
    expect(uncommittedProblem(out)).toBeNull();
    expect(uncommittedProblem(`${out} M viewer/a.js\n`)).toContain("viewer/a.js");
  });
  it("lists at most ten files", () => {
    const lines = Array.from({ length: 12 }, (_, i) => ` M app/f${i}.ts`).join("\n");
    const p = uncommittedProblem(lines) ?? "";
    expect(p).toContain("app/f9.ts");
    expect(p).not.toContain("app/f10.ts");
    expect(p).toContain("and 2 more");
  });
});
