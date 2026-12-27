import { describe, expect, it } from "vitest";
import { parseMarkup } from "./markups";

const ring2 = [[-100.0, 40.0], [-99.99, 40.0], [-99.99, 40.01], [-100.0, 40.0]];
const ring3 = ring2.map(([x, y], i) => [x, y, 5800 + i]);

describe("parseMarkup", () => {
  it("keeps a 2D markup as [lon, lat]", () => {
    const m = parseMarkup({ kind: "Area", label: "100 ft²", detail: "", geometry: { type: "Polygon", coordinates: [ring2] } });
    expect(m?.geometry.coordinates).toEqual([ring2]);
  });

  it("keeps heights picked in 3D", () => {
    const line = [[-100.0, 40.0, 5801.25], [-99.99, 40.0, 5799.5]];
    const m = parseMarkup({ kind: "Distance", label: "10 ft", detail: "", geometry: { type: "LineString", coordinates: line } });
    expect(m?.geometry.coordinates).toEqual(line);
    const v = parseMarkup({ kind: "Volume", label: "Volume · 1.0 yd³ cut", detail: "", geometry: { type: "Polygon", coordinates: [ring3] } });
    expect(v?.geometry.coordinates).toEqual([ring3]);
  });

  it("drops heights when only some points have one", () => {
    const mixed = [ring3[0], ...ring2.slice(1)];
    const m = parseMarkup({ kind: "Area", label: "a", detail: "", geometry: { type: "Polygon", coordinates: [mixed] } });
    expect(m?.geometry.coordinates).toEqual([ring2]);
  });

  it("takes a Note as a polygon only", () => {
    const n = parseMarkup({ kind: "Note", label: "Note", detail: "", geometry: { type: "Polygon", coordinates: [ring2] } });
    expect(n?.kind).toBe("Note");
    expect(n?.geometry.coordinates).toEqual([ring2]);
    const line = [[-100.0, 40.0], [-99.99, 40.0]];
    expect(parseMarkup({ kind: "Note", label: "Note", detail: "", geometry: { type: "LineString", coordinates: line } })).toBeNull();
    expect(parseMarkup({ kind: "Pin", label: "Note", detail: "", geometry: { type: "Polygon", coordinates: [ring2] } })).toBeNull();
  });

  it("takes a Point as one spot only", () => {
    const p = parseMarkup({ kind: "Point", label: "El. 5,280.12 ft", detail: "X", geometry: { type: "Point", coordinates: [-100.0, 40.0, 5280.12] } });
    expect(p?.kind).toBe("Point");
    expect(p?.geometry).toEqual({ type: "Point", coordinates: [-100.0, 40.0, 5280.12] });
    expect(parseMarkup({ kind: "Point", label: "a", detail: "", geometry: { type: "Point", coordinates: [-100.0, 140.0] } })).toBeNull();
    expect(parseMarkup({ kind: "Point", label: "a", detail: "", geometry: { type: "Polygon", coordinates: [ring2] } })).toBeNull();
    expect(parseMarkup({ kind: "Area", label: "a", detail: "", geometry: { type: "Point", coordinates: [-100.0, 40.0] } })).toBeNull();
  });

  it("rejects bad heights and extra coordinates", () => {
    const geom = (c: unknown[]) => ({ kind: "Distance", label: "a", detail: "", geometry: { type: "LineString", coordinates: c } });
    expect(parseMarkup(geom([[-100.0, 40.0, "5800"], [-99.99, 40.0, 1]]))).toBeNull();
    expect(parseMarkup(geom([[-100.0, 40.0, 1e9], [-99.99, 40.0, 1]]))).toBeNull();
    expect(parseMarkup(geom([[-100.0, 40.0, 1, 2], [-99.99, 40.0, 1, 2]]))).toBeNull();
    expect(parseMarkup(geom([[-100.0, 40.0, Number.NaN], [-99.99, 40.0, 1]]))).toBeNull();
  });
});
