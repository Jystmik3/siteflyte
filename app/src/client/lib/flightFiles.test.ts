import { describe, expect, it } from "vitest";
import {
  changedFiles,
  classifyExports,
  fileFingerprint,
  formatGB,
  mapSources,
  planResume,
  type JobView,
} from "./flightFiles";

// A PIX4Dmatic export folder as the software writes it (names and byte sizes).
const TOP: [string, number][] = [
  ["20261117DEMO-TIN 1.xml", 2297518],
  ["20261117DEMO-dense_point_cloud.laz", 923698874],
  ["20261117DEMO-dsm.tiff", 423198169],
  ["20261117DEMO-dsm.tiff.aux.xml", 434],
  ["20261117DEMO-gcps.csv", 836],
  ["20261117DEMO-gcpsV2.csv", 836],
  ["20261117DEMO-ground-TIN.xml", 14769122],
  ["20261117DEMO-ground-TIN.zip", 2480988],
  ["20261117DEMO-layers.dxf", 171436],
  ["20261117DEMO-layers.prj", 1873],
  ["20261117DEMO-mesh.laz", 3224731269],
  ["20261117DEMO-orthomosaic.tiff", 990348560],
  ["20261117DEMO-orthomosaic.tiff.aux.xml", 10117],
  ["20261117DEMO-terrain-only.laz", 607637105],
  ["20261117DEMO-tie_points_marks.txt", 7780],
  ["20261117DEMOv2-gcps.csv", 836],
];
const MESH: [string, number][] = [
  ["mesh.mtl", 160],
  ["mesh.obj", 809494574],
  ["mesh_0.jpg", 23102906],
  ["mesh_1.jpg", 23492050],
  ["mesh_2.jpg", 23238385],
  ["mesh_3.jpg", 25740135],
  ["offset.xyz", 34],
];
const demo = [
  ...TOP.map(([name, size]) => ({ name, size, path: `exports/${name}` })),
  ...MESH.map(([name, size]) => ({
    name,
    size,
    path: `exports/20261117DEMO-obj_mesh/${name}`,
  })),
];

describe("classifyExports", () => {
  it("finds the flight's inputs in a PIX4Dmatic export folder", () => {
    const r = classifyExports(demo);
    expect(r.error).toBeNull();
    expect(r.missing).toEqual([]);
    expect(r.date).toBe("2026-11-17");
    expect(r.inputs.map((i) => i.role)).toEqual([
      "ortho",
      "dsm",
      "pointcloud",
      ...Array(7).fill("mesh"),
    ]);
    expect(r.inputs.map((i) => i.index)).toEqual(r.inputs.map((_, k) => k));
    expect(
      r.inputs.filter((i) => i.role === "mesh").map((i) => i.name),
    ).toEqual(MESH.map(([n]) => n));
    expect(r.ignored).toEqual(
      expect.arrayContaining([
        "20261117DEMO-mesh.laz",
        "20261117DEMO-terrain-only.laz",
        "20261117DEMO-gcps.csv",
        "20261117DEMO-dsm.tiff.aux.xml",
        "20261117DEMO-layers.dxf",
        "20261117DEMO-layers.prj",
      ]),
    );
    expect(r.ignored).toHaveLength(13);
    const inputs = [990348560, 423198169, 923698874, ...MESH.map(([, s]) => s)];
    expect(r.totalBytes).toBe(inputs.reduce((a, b) => a + b, 0));
  });

  it("works on loose files picked without a folder", () => {
    const r = classifyExports([
      {
        name: "20260105X-orthomosaic.tiff",
        size: 5,
        path: "20260105X-orthomosaic.tiff",
      },
    ]);
    expect(r.error).toBeNull();
    expect(r.missing).toEqual(["dsm", "pointcloud", "mesh"]);
    expect(r.date).toBe("2026-01-05");
  });

  it("needs the orthomosaic", () => {
    const r = classifyExports(
      demo.filter((f) => !f.name.includes("orthomosaic")),
    );
    expect(r.error).toBe(
      "No orthomosaic found (a GeoTIFF with \"ortho\" in its name, such as site-orthomosaic.tif).",
    );
  });

  it("takes the mesh folder by itself, dated by the folder's name", () => {
    const r = classifyExports(
      MESH.map(([name, size]) => ({
        name,
        size,
        path: `20261201DEMO-obj_mesh/${name}`,
      })),
    );
    expect(r.error).toBeNull();
    expect(r.meshOnly).toBe(true);
    expect(r.date).toBe("2026-12-01");
    expect(r.inputs.every((i) => i.role === "mesh")).toBe(true);
    expect(r.inputs).toHaveLength(MESH.length);
    expect(classifyExports(demo).meshOnly).toBe(false);
  });

  it("a mesh with a DSM but no orthomosaic is not a mesh alone", () => {
    const r = classifyExports(
      demo.filter((f) => !f.name.includes("orthomosaic")),
    );
    expect(r.meshOnly).toBe(false);
    expect(r.error).not.toBeNull();
  });

  it("stops at 7 GB", () => {
    // Grow the mesh until the inputs total 7.4 GB.
    const others = classifyExports(demo).totalBytes - 809494574;
    const r = classifyExports(
      demo.map((f) =>
        f.name === "mesh.obj"
          ? { ...f, size: Math.round(7.4 * 1024 ** 3) - others }
          : f,
      ),
    );
    expect(r.error).toBe("These files add up to 7.4 GB; the limit is 7 GB.");
  });

  const pick = (paths: string[]) =>
    paths.map((path) => ({ path, name: path.split("/").pop()!, size: 10 }));
  const roles = (r: ReturnType<typeof classifyExports>) =>
    Object.fromEntries(r.inputs.map((i) => [i.name, i.role]));

  it("reads a Metashape-style export, leaving out a mesh it can't place", () => {
    const r = classifyExports(
      pick([
        "job/20261201 Site orthomosaic.tif",
        "job/20261201 Site DEM.tif",
        "job/20261201 Site dense_cloud.laz",
        "job/report.pdf",
        "job/model/model.obj",
        "job/model/model.mtl",
        "job/model/model.jpg",
      ]),
    );
    expect(r.error).toBeNull();
    expect(r.date).toBe("2026-12-01");
    expect(roles(r)).toEqual({
      "20261201 Site orthomosaic.tif": "ortho",
      "20261201 Site DEM.tif": "dsm",
      "20261201 Site dense_cloud.laz": "pointcloud",
    });
    // No offset.xyz: the converter couldn't place it, so it isn't uploaded.
    expect(r.missing).toEqual(["mesh"]);
  });

  it("keeps the other exports when the mesh shares their folder", () => {
    const r = classifyExports(
      pick([
        "Site/20261201/a-orthomosaic.tif",
        "Site/20261201/a-dsm.tif",
        "Site/20261201/a.laz",
        "Site/20261201/model.obj",
        "Site/20261201/model.mtl",
        "Site/20261201/offset.xyz",
        "Site/20261201/notes.txt",
      ]),
    );
    expect(r.error).toBeNull();
    expect(roles(r)).toEqual({
      "a-orthomosaic.tif": "ortho",
      "a-dsm.tif": "dsm",
      "a.laz": "pointcloud",
      "model.obj": "mesh",
      "model.mtl": "mesh",
      "offset.xyz": "mesh",
    });
    expect(r.ignored).toEqual(["notes.txt"]);
  });

  it("reads a Pix4Dmapper project folder", () => {
    const r = classifyExports(
      pick([
        "p/1_initial/report/p_report.pdf",
        "p/2_densification/point_cloud/p_group1_densified_point_cloud.laz",
        "p/2_densification/3d_mesh/p_simplified_3d_mesh.obj",
        "p/3_dsm_ortho/1_dsm/p_dsm.tif",
        "p/3_dsm_ortho/2_mosaic/p_transparent_mosaic_group1.tif",
      ]),
    );
    expect(r.error).toBeNull();
    expect(roles(r)).toEqual({
      "p_transparent_mosaic_group1.tif": "ortho",
      "p_dsm.tif": "dsm",
      "p_group1_densified_point_cloud.laz": "pointcloud",
    });
  });

  it("reads OpenDroneMap's default output and DroneDeploy names", () => {
    const odm = classifyExports(
      pick([
        "odm/odm_orthophoto/odm_orthophoto.tif",
        "odm/odm_dem/dsm.tif",
        "odm/odm_dem/dtm.tif",
        "odm/odm_georeferenced_model/odm_georeferenced_model.laz",
        "odm/odm_texturing/odm_textured_model_geo.obj",
        "odm/odm_texturing_25d/odm_textured_model_geo.obj",
      ]),
    );
    expect(odm.error).toBeNull();
    expect(odm.missing).toEqual(["mesh"]);
    expect(roles(odm)["dsm.tif"]).toBe("dsm");
    const dd = classifyExports(
      pick(["dd/Site-orthophoto.tif", "dd/Site-elevation.tif", "dd/Site-points.laz"]),
    );
    expect(dd.error).toBeNull();
    expect(roles(dd)["Site-points.laz"]).toBe("pointcloud"); // the only .laz
    expect(roles(dd)["Site-elevation.tif"]).toBe("dsm");
  });

  it("uses the whole ortho over its tiles, and skips a sparse cloud", () => {
    const r = classifyExports(
      pick([
        "x/a-orthomosaic.tif",
        "x/a-orthomosaic_0_0.tif",
        "x/a-orthomosaic_0_1.tif",
        "x/a-sparse_point_cloud.laz",
        "x/a-dense_point_cloud.laz",
      ]),
    );
    expect(r.error).toBeNull();
    expect(roles(r)).toEqual({
      "a-orthomosaic.tif": "ortho",
      "a-dense_point_cloud.laz": "pointcloud",
    });
  });

  it("doesn't guess among several unnamed point clouds", () => {
    const r = classifyExports(
      pick(["x/site-ortho.tif", "x/site-a.laz", "x/site-b.laz"]),
    );
    expect(r.missing).toContain("pointcloud");
    expect(r.ignored).toEqual(["site-a.laz", "site-b.laz"]);
  });

  it("has no date when the names don't start with one", () => {
    const r = classifyExports([
      { name: "site-orthomosaic.tiff", size: 5, path: "site-orthomosaic.tiff" },
    ]);
    expect(r.date).toBeNull();
  });
});

describe("formatGB", () => {
  it("uses 1024^3", () => {
    expect(formatGB(3.2 * 1024 ** 3)).toBe("3.2 GB");
  });
});

const job = (
  done: boolean[],
  partsDone: Record<number, number[]>,
): JobView => ({
  id: "a".repeat(26),
  dir: "20261117",
  label: "",
  state: "uploading",
  attempt: 0,
  files: [
    {
      role: "ortho",
      name: "o-orthomosaic.tiff",
      size: 4.5 * 50 * 1024 * 1024,
      done: done[0],
    },
    { role: "dsm", name: "o-dsm.tiff", size: 10, done: done[1] },
  ],
  partsDone,
  steps: null,
  live: [],
  message: null,
  warnings: [],
  startedAt: null,
  finishedAt: null,
  minutes: null,
});

describe("planResume", () => {
  const picked = [
    {
      role: "ortho" as const,
      name: "o-orthomosaic.tiff",
      size: 4.5 * 50 * 1024 * 1024,
    },
    { role: "dsm" as const, name: "o-dsm.tiff", size: 10 },
  ];

  it("lists the parts still to send, skipping finished files", () => {
    const r = planResume(job([false, true], { 0: [1, 2, 3] }), picked);
    expect(r).toEqual({ ok: true, todo: [{ fileIndex: 0, parts: [4, 5] }] });
  });

  it("starts a file with no parts yet at part 1", () => {
    const r = planResume(job([true, false], {}), picked);
    expect(r).toEqual({ ok: true, todo: [{ fileIndex: 1, parts: [1] }] });
  });

  it("keeps a file whose parts are all in but isn't completed", () => {
    const r = planResume(job([false, true], { 0: [1, 2, 3, 4, 5] }), picked);
    expect(r).toEqual({ ok: true, todo: [{ fileIndex: 0, parts: [] }] });
  });

  it("refuses a file of another size", () => {
    const r = planResume(job([false, false], {}), [
      picked[0],
      { ...picked[1], size: 11 },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.error).toMatch(
        /^This isn't the same file as before \(.*\)\. Pick the original files, or cancel the upload\.$/,
      );
  });

  it("refuses a missing or extra file", () => {
    expect(planResume(job([false, false], {}), [picked[0]]).ok).toBe(false);
    expect(
      planResume(job([false, false], {}), [
        ...picked,
        { role: "pointcloud", name: "x.laz", size: 1 },
      ]).ok,
    ).toBe(false);
  });
});

describe("mapSources", () => {
  it("finds each job file by role and name, whatever order it was picked in", () => {
    const picked = ["b-dsm.tiff", "x.csv", "a-orthomosaic.tiff"].map(
      (name) => ({
        name,
        size: 1,
        path: name,
      }),
    );
    const c = classifyExports(picked);
    const map = mapSources(
      [
        { role: "ortho", name: "a-orthomosaic.tiff" },
        { role: "dsm", name: "b-dsm.tiff" },
      ],
      c.inputs,
      picked.map((p) => p.name),
    );
    expect(map.get(0)).toBe("a-orthomosaic.tiff");
    expect(map.get(1)).toBe("b-dsm.tiff");
    expect(map.size).toBe(2);
  });
});

describe("fileFingerprint", () => {
  const MIB = 1024 * 1024;
  const file = (bytes: Uint8Array, lastModified = 1_797_000_000_000) =>
    new File([bytes as BlobPart], "a-orthomosaic.tiff", { lastModified });
  const big = () => {
    const b = new Uint8Array(3 * MIB);
    b.fill(1, 0, MIB);
    b.fill(2, MIB, 2 * MIB);
    b.fill(3, 2 * MIB);
    return b;
  };

  it("is the same for the same file, a 64-character hash", async () => {
    const a = await fileFingerprint(file(big()));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await fileFingerprint(file(big()))).toBe(a);
  });

  it("changes with the first or last 1 MiB, the size and the modified time", async () => {
    const a = await fileFingerprint(file(big()));
    const first = big();
    first[10] = 9;
    const last = big();
    last[3 * MIB - 1] = 9;
    expect(await fileFingerprint(file(first))).not.toBe(a);
    expect(await fileFingerprint(file(last))).not.toBe(a);
    expect(await fileFingerprint(file(big().slice(0, 3 * MIB - 1)))).not.toBe(a);
    expect(await fileFingerprint(file(big(), 1_797_000_000_001))).not.toBe(a);
  });

  it("reads only the two ends: the middle doesn't count", async () => {
    const middle = big();
    middle[MIB + 5] = 9;
    expect(await fileFingerprint(file(middle))).toBe(await fileFingerprint(file(big())));
  });

  it("takes a file smaller than 1 MiB", async () => {
    expect(await fileFingerprint(file(new Uint8Array([1, 2, 3])))).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("changedFiles", () => {
  const job = {
    files: [
      { role: "ortho" as const, name: "a.tiff", size: 1, done: true, fingerprint: "aa" },
      { role: "dsm" as const, name: "b.tiff", size: 1, done: false, fingerprint: "bb" },
      { role: "pointcloud" as const, name: "c.laz", size: 1, done: false },
    ],
  };

  it("lists the files whose fingerprint is no longer the job's, finished ones too", () => {
    expect(changedFiles(job, new Map([[0, "aa"], [1, "bb"], [2, "cc"]]))).toEqual([]);
    expect(changedFiles(job, new Map([[0, "xx"], [1, "yy"], [2, "cc"]]))).toEqual([0, 1]);
  });

  it("never lists a file of an upload from before fingerprints", () => {
    expect(changedFiles(job, new Map([[2, "zz"]]))).toEqual([]);
  });
});
