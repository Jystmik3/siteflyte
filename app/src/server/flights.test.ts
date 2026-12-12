import { describe, expect, it } from "vitest";
import type { flightJobs, sites } from "@/db/schema";
import {
  canCreateJob,
  canStartJob,
  claimSiteCrs,
  jobView,
  parseNewJob,
  type ClaimRequest,
  type JobStatus,
} from "./flights";

// A flight as PIX4Dmatic exports it.
const MESH = [
  { role: "mesh", name: "mesh.obj", size: 412_337_201 },
  { role: "mesh", name: "mesh.mtl", size: 412 },
  { role: "mesh", name: "offset.xyz", size: 38 },
  { role: "mesh", name: "mesh_material0000_map_Kd.jpg", size: 31_522_871 },
  { role: "mesh", name: "mesh_material0001_map_Kd.jpg", size: 30_118_402 },
  { role: "mesh", name: "mesh_material0002_map_Kd.jpg", size: 29_870_115 },
  { role: "mesh", name: "mesh_material0003_map_Kd.jpg", size: 28_004_967 },
];
const DEMO = {
  dir: "20261117",
  label: "",
  replace: false,
  files: [
    { role: "ortho", name: "20261117DEMO-orthomosaic.tiff", size: 990_348_560 },
    { role: "dsm", name: "20261117DEMO-dsm.tiff", size: 423_198_169 },
    {
      role: "pointcloud",
      name: "20261117DEMO-dense_point_cloud.laz",
      size: 923_698_874,
    },
    ...MESH,
  ],
};
const GB = 1024 ** 3;

describe("parseNewJob", () => {
  it("accepts DEMO Nov 17", () => {
    const job = parseNewJob(DEMO);
    expect(typeof job).toBe("object");
    if (typeof job === "string") return;
    expect(job.dir).toBe("20261117");
    expect(job.label).toBe("");
    expect(job.replace).toBe(false);
    expect(job.files).toHaveLength(10);
    expect(job.files.filter((f) => f.role === "mesh")).toHaveLength(7);
  });

  it("needs an orthomosaic", () => {
    expect(
      parseNewJob({
        ...DEMO,
        files: DEMO.files.filter((f) => f.role !== "ortho"),
      }),
    ).toBe("A flight needs an orthomosaic.");
  });

  it("takes a 3D mesh by itself, to add to a live flight", () => {
    const job = parseNewJob({ ...DEMO, files: MESH });
    expect(typeof job).toBe("object");
    if (typeof job === "string") return;
    expect(job.meshOnly).toBe(true);
    expect(job.files).toHaveLength(MESH.length);
    const whole = parseNewJob(DEMO);
    expect(typeof whole === "object" && whole.meshOnly).toBe(false);
  });

  it("a mesh by itself needs its .obj and offset.xyz", () => {
    expect(
      parseNewJob({
        ...DEMO,
        files: MESH.filter((f) => f.name !== "offset.xyz"),
      }),
    ).toBe("The 3D mesh needs its offset.xyz file.");
    expect(
      parseNewJob({
        ...DEMO,
        files: MESH.filter((f) => f.name !== "mesh.obj"),
      }),
    ).toBe("The 3D mesh needs its .obj file.");
    // A mesh and a DSM without the orthomosaic is still not a flight.
    expect(
      parseNewJob({ ...DEMO, files: [DEMO.files[1], ...MESH] }),
    ).toBe("A flight needs an orthomosaic.");
  });

  it("refuses more than 7 GB", () => {
    const files = [
      { role: "ortho", name: "a-orthomosaic.tiff", size: Math.round(7.4 * GB) },
    ];
    expect(parseNewJob({ ...DEMO, files })).toBe(
      "This flight is 7.4 GB; the limit is 7 GB.",
    );
    expect(
      typeof parseNewJob({ ...DEMO, files: [{ ...files[0], size: 7 * GB }] }),
    ).toBe("object");
  });

  it("refuses a date that isn't one", () => {
    expect(typeof parseNewJob({ ...DEMO, dir: "20261341" })).toBe("string");
    expect(typeof parseNewJob({ ...DEMO, dir: "2026111" })).toBe("string");
    expect(typeof parseNewJob({ ...DEMO, dir: "20260230" })).toBe("string");
  });

  it("refuses an unknown role and two orthomosaics", () => {
    expect(
      typeof parseNewJob({
        ...DEMO,
        files: [...DEMO.files, { role: "dxf", name: "a.dxf", size: 10 }],
      }),
    ).toBe("string");
    expect(
      typeof parseNewJob({
        ...DEMO,
        files: [
          ...DEMO.files,
          { role: "ortho", name: "b-orthomosaic.tiff", size: 10 },
        ],
      }),
    ).toBe("string");
  });

  it("refuses a mesh with no .obj", () => {
    const files = DEMO.files.filter((f) => f.name !== "mesh.obj");
    expect(typeof parseNewJob({ ...DEMO, files })).toBe("string");
  });

  it("refuses names with / or ..", () => {
    const named = (name: string) => ({
      ...DEMO,
      files: [{ role: "ortho", name, size: 10 }],
    });
    expect(typeof parseNewJob(named("a/b-orthomosaic.tiff"))).toBe("string");
    expect(typeof parseNewJob(named("..orthomosaic.tiff"))).toBe("string");
    expect(typeof parseNewJob(named("a\\b.tiff"))).toBe("string");
    expect(typeof parseNewJob(named("b-orthomosaic.tiff"))).toBe("object");
  });

  it("refuses a body that isn't a job", () => {
    expect(typeof parseNewJob(null)).toBe("string");
    expect(typeof parseNewJob({ ...DEMO, files: "x" })).toBe("string");
    expect(typeof parseNewJob({ ...DEMO, label: 5 })).toBe("string");
    expect(
      typeof parseNewJob({
        ...DEMO,
        files: [{ role: "ortho", name: "a.tiff", size: -1 }],
      }),
    ).toBe("string");
  });
});

describe("canStartJob", () => {
  const a = { id: "a", dir: "20261117", state: "failed" };
  it("refuses a retry while another job for that date is uploading or converting", () => {
    for (const state of ["uploading", "converting"])
      expect(canStartJob([a, { id: "b", dir: "20261117", state }], a)).toBe(
        false,
      );
  });
  it("allows it when the others are finished or for another date, ignoring the job itself", () => {
    expect(canStartJob([{ ...a, state: "uploading" }], a)).toBe(true);
    expect(
      canStartJob([a, { id: "b", dir: "20261117", state: "done" }], a),
    ).toBe(true);
    expect(
      canStartJob([a, { id: "b", dir: "20261103", state: "converting" }], a),
    ).toBe(true);
  });
});

describe("canCreateJob", () => {
  it("refuses while a job for that date is uploading or converting", () => {
    expect(
      canCreateJob([{ dir: "20261117", state: "uploading" }], "20261117"),
    ).toBe(false);
    expect(
      canCreateJob([{ dir: "20261117", state: "converting" }], "20261117"),
    ).toBe(false);
  });

  it("allows once the earlier job is done, failed or canceled", () => {
    for (const state of ["done", "failed", "canceled"])
      expect(canCreateJob([{ dir: "20261117", state }], "20261117")).toBe(true);
  });

  it("allows another date", () => {
    expect(
      canCreateJob([{ dir: "20261103", state: "converting" }], "20261117"),
    ).toBe(true);
  });
});

describe("jobView", () => {
  const T0 = Date.parse("2026-12-03T18:00:00.000Z");
  const min = 60_000;
  const row: typeof flightJobs.$inferSelect = {
    id: "abc12xyz0000000000000000000",
    siteCode: "DEMO",
    dir: "20261117",
    label: "",
    replace: false,
    state: "converting",
    attempt: 2,
    files: JSON.stringify([
      {
        role: "ortho",
        name: "o.tiff",
        size: 10,
        key: "k",
        uploadId: null,
        done: true,
      },
    ]),
    error: null,
    warnings: "[]",
    createdBy: "admin@example.com",
    createdAt: "2026-12-03 17:50:00",
    startedAt: new Date(T0).toISOString(),
    finishedAt: null,
    minutes: null,
    activityAt: null,
    inputsPurgedAt: null,
  };
  const status = (over: Partial<JobStatus> = {}): JobStatus => ({
    jobId: row.id,
    attempt: 2,
    state: "running",
    steps: {
      check: "done",
      ortho: "done",
      dsm: "running",
      pointcloud: "pending",
      mesh: "pending",
      publish: "pending",
    },
    live: [],
    message: null,
    warnings: [],
    startedAt: new Date(T0 + min).toISOString(),
    updatedAt: new Date(T0 + 5 * min).toISOString(),
    finishedAt: null,
    ...over,
  });

  it("shows a running job's steps", () => {
    const v = jobView(row, [], status(), T0 + 6 * min);
    expect(v.state).toBe("converting");
    expect(v.steps?.dsm).toBe("running");
    expect(v.minutes).toBeNull();
    expect(v.files).toEqual([
      { role: "ortho", name: "o.tiff", size: 10, done: true },
    ]);
  });

  it("takes a done status of the same attempt, with its minutes", () => {
    const fin = new Date(T0 + 42 * min).toISOString();
    const v = jobView(
      row,
      [],
      status({
        state: "done",
        live: ["2d", "3d"],
        updatedAt: fin,
        finishedAt: fin,
        warnings: ["w"],
      }),
      T0 + 43 * min,
    );
    expect(v.state).toBe("done");
    expect(v.minutes).toBe(42);
    expect(v.finishedAt).toBe(fin);
    expect(v.live).toEqual(["2d", "3d"]);
    expect(v.warnings).toEqual(["w"]);
  });

  it("takes a failed status's message", () => {
    const fin = new Date(T0 + 3 * min).toISOString();
    const v = jobView(
      row,
      [],
      status({
        state: "failed",
        message: "The files are in latitude/longitude.",
        finishedAt: fin,
      }),
      T0 + 4 * min,
    );
    expect(v.state).toBe("failed");
    expect(v.message).toBe("The files are in latitude/longitude.");
    expect(v.minutes).toBe(3);
  });

  it("ignores a status of an older attempt", () => {
    const fin = new Date(T0 + 2 * min).toISOString();
    const v = jobView(
      row,
      [],
      status({ attempt: 1, state: "done", finishedAt: fin }),
      T0 + 3 * min,
    );
    expect(v.state).toBe("converting");
    expect(v.steps).toBeNull();
  });

  it("fails a job whose status stopped 15 min ago", () => {
    const v = jobView(row, [], status(), T0 + 5 * min + 15 * min + 1);
    expect(v.state).toBe("failed");
    expect(v.message).toBe("The conversion stopped responding. Retry it.");
  });

  it("fails a job started over 75 min ago", () => {
    const v = jobView(
      row,
      [],
      status({ updatedAt: new Date(T0 + 74 * min).toISOString() }),
      T0 + 75 * min + 1,
    );
    expect(v.state).toBe("failed");
    expect(v.message).toBe("The conversion stopped responding. Retry it.");
  });

  it("keeps a job whose heartbeat is recent, even during a long mesh step", () => {
    const v = jobView(
      row,
      [],
      status({ updatedAt: new Date(T0 + 50 * min).toISOString() }),
      T0 + 52 * min,
    );
    expect(v.state).toBe("converting");
  });

  it("waits 20 min for a first status (the Worker may take 15 to start)", () => {
    expect(jobView(row, [], null, T0 + 16 * min).state).toBe("converting");
    expect(jobView(row, [], null, T0 + 20 * min).state).toBe("converting");
    const v = jobView(row, [], null, T0 + 20 * min + 1);
    expect(v.state).toBe("failed");
    expect(v.message).toBe("The conversion stopped responding. Retry it.");
  });

  it("lists the parts uploaded per file", () => {
    const uploading = {
      ...row,
      state: "uploading" as const,
      attempt: 0,
      startedAt: null,
    };
    const parts = [
      { fileIndex: 0, partNumber: 2 },
      { fileIndex: 0, partNumber: 1 },
      { fileIndex: 3, partNumber: 1 },
    ];
    expect(jobView(uploading, parts, null, T0).partsDone).toEqual({
      0: [1, 2],
      3: [1],
    });
  });
});

describe("claimSiteCrs", () => {
  const empty: typeof sites.$inferSelect = {
    code: "TS17",
    name: "Test",
    client: null,
    ownerPilotId: null,
    closedAt: null,
    crsClaimedBy: null,
    crsCode: null,
    crsName: null,
    crsWkt: null,
    crsProj4: null,
    crsUnit: null,
    vDatum: null,
    vName: null,
    vUnit: null,
    dsmGrid: null,
    createdBy: "admin@example.com",
    createdAt: "2026-12-03 00:00:00",
  };
  const demo: typeof sites.$inferSelect = {
    ...empty,
    code: "DEMO",
    crsCode: "EPSG:6428",
    crsName: "NAD83(2011) / Colorado Central (ftUS)",
    crsWkt: "PROJCS[...]",
    crsProj4: "+proj=lcc +units=us-ft",
    crsUnit: "ftUS",
    vDatum: "EPSG:6360",
    vName: "NAVD88 height (ftUS)",
    vUnit: "ftUS",
    dsmGrid: "-11681000,4790000,-11679000,4792000",
  };
  const req: ClaimRequest = {
    jobId: "abc12xyz0000000000000000000",
    attempt: 1,
    site: "ts17",
    horizontal: {
      code: "EPSG:6342",
      name: "NAD83(2011) / UTM zone 13N",
      wkt: "PROJCS[UTM]",
      proj4: "+proj=utm +zone=13",
      unit: "m",
    },
    vertical: { datum: "EPSG:5703", name: "NAVD88 height", unit: "m" },
    grid: [1, 2, 3, 4],
  };

  it("claims an empty site with what the flight has", () => {
    const { set, reply } = claimSiteCrs(empty, req);
    expect(set).toEqual({
      crsCode: "EPSG:6342",
      crsName: "NAD83(2011) / UTM zone 13N",
      crsWkt: "PROJCS[UTM]",
      crsProj4: "+proj=utm +zone=13",
      crsUnit: "m",
      vDatum: "EPSG:5703",
      vName: "NAVD88 height",
      vUnit: "m",
      dsmGrid: "1,2,3,4",
    });
    expect(reply).toEqual({
      horizontal: req.horizontal,
      vertical: req.vertical,
      grid: [1, 2, 3, 4],
    });
  });

  it("answers with the stored system, even when the flight differs", () => {
    const { set, reply } = claimSiteCrs(demo, req);
    expect(set).toBeNull();
    expect(reply).toEqual({
      horizontal: {
        code: "EPSG:6428",
        name: "NAD83(2011) / Colorado Central (ftUS)",
        wkt: "PROJCS[...]",
        proj4: "+proj=lcc +units=us-ft",
        unit: "ftUS",
      },
      vertical: {
        datum: "EPSG:6360",
        name: "NAVD88 height (ftUS)",
        unit: "ftUS",
      },
      grid: [-11681000, 4790000, -11679000, 4792000],
    });
  });

  it("leaves heights and grid unset when the flight has none", () => {
    const { set, reply } = claimSiteCrs(empty, {
      ...req,
      vertical: null,
      grid: null,
    });
    expect(set).not.toHaveProperty("vDatum");
    expect(set).not.toHaveProperty("dsmGrid");
    expect(set?.crsCode).toBe("EPSG:6342");
    expect(reply.vertical).toBeNull();
    expect(reply.grid).toBeNull();
  });

  const flat = {
    ...demo,
    vDatum: null,
    vName: null,
    vUnit: null,
    dsmGrid: null,
  };

  it("adds heights and grid later from a flight in exactly the stored system", () => {
    const same = {
      ...req,
      horizontal: {
        code: "EPSG:6428",
        name: "NAD83(2011) / Colorado Central (ftUS)",
        wkt: "PROJCS[...]",
        proj4: "+proj=lcc +units=us-ft",
        unit: "ftUS" as const,
      },
    };
    const { set, reply } = claimSiteCrs(flat, same);
    expect(set).toEqual({
      vDatum: "EPSG:5703",
      vName: "NAVD88 height",
      vUnit: "m",
      dsmGrid: "1,2,3,4",
    });
    expect(reply.horizontal?.code).toBe("EPSG:6428");
    expect(reply.vertical).toEqual(req.vertical);
  });

  it("takes no heights or grid from a flight in another system", () => {
    // EPSG:6342 against the stored EPSG:6428: the converter will refuse this flight.
    const { set, reply } = claimSiteCrs(flat, req);
    expect(set).toBeNull();
    expect(reply.vertical).toBeNull();
    expect(reply.grid).toBeNull();
    // Same code but different WKT is not the same system either.
    const otherWkt = {
      ...req,
      horizontal: {
        ...req.horizontal!,
        code: "EPSG:6428",
        wkt: "PROJCS[other]",
      },
    };
    expect(claimSiteCrs(flat, otherWkt).set).toBeNull();
  });

  it("sets nothing for a claim that sends no system, and answers with what is stored", () => {
    const gate = { ...req, horizontal: null, vertical: null, grid: null };
    expect(claimSiteCrs(empty, gate)).toEqual({
      set: null,
      reply: { horizontal: null, vertical: null, grid: null },
    });
    const stored = claimSiteCrs(demo, gate);
    expect(stored.set).toBeNull();
    expect(stored.reply.horizontal?.code).toBe("EPSG:6428");
    expect(stored.reply.vertical?.datum).toBe("EPSG:6360");
  });

  it("keeps a 'none' datum", () => {
    const none = { ...empty, vDatum: "none", vName: "", vUnit: "m" };
    expect(claimSiteCrs(none, req).reply.vertical).toEqual({
      datum: "none",
      name: "",
      unit: "m",
    });
  });
});
