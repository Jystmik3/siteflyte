// A DXF's text to the linework and description the Manage page uploads (run in worker.ts).
import { flattenDxf, piecesOf } from "./flatten";
import { readDxf } from "./read";
import { removeStrays, straysNote } from "./strays";
import type { DrawingMeta, Linework } from "./types";

export const NOTHING_MESSAGE = "This drawing has nothing SiteFlyte can show yet.";

export type DxfResult =
  | { type: "done"; linework: Linework; meta: DrawingMeta }
  | { type: "error"; error: string };

export function processDxf(text: string, progress: (step: "reading" | "drawing") => void = () => {}): DxfResult {
  progress("reading");
  const read = readDxf(text);
  if (!read.ok) return { type: "error", error: read.error };
  progress("drawing");
  const flat = flattenDxf(read.doc);
  const { linework, removed, bbox } = removeStrays(flat.linework);
  if (linework.layers.length === 0)
    return { type: "error", error: [NOTHING_MESSAGE, ...flat.notes].join(" ") };
  const notes = [...flat.notes, ...(removed ? [straysNote(removed)] : [])];
  return {
    type: "done",
    linework,
    meta: {
      bbox,
      layers: linework.layers.map((l) => ({ name: l.name, color: l.color, on: l.on, count: piecesOf(l) })),
      notes,
    },
  };
}
