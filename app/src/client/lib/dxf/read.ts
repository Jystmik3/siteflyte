// Reads a DXF in the browser (in a Web Worker: see worker.ts) with dxf-parser, plus the
// entity types it does not know that a civil drawing needs: hatches (their outlines), block
// attributes (the text of a block, such as a point's number) and leaders. Everything else it
// does not read is counted, so the Manage page can say what was left out.
import DxfParser, { type IDxf } from "dxf-parser";

export type Group = [number, string | number];
/** An entity kept as its raw groups, read by flatten.ts. */
export type RawEntity = { type: string; layer?: string; colorIndex?: number; groups: Group[] };
export type ParsedDxf = IDxf & {
  /** Entity types in the ENTITIES section, with how many of each. */
  counts: Record<string, number>;
};

export const BINARY_MESSAGE = "This is a binary DXF. Save it from CAD as an ASCII DXF.";
export const NOT_DXF_MESSAGE = "This file isn't a DXF.";

// Kept raw and turned into lines by flatten.ts.
const RAW = ["HATCH", "ATTRIB", "LEADER"];

type Scanner = { next(): { code: number; value: string | number }; isEOF(): boolean };

function rawHandler(name: string) {
  return class {
    ForEntityName = name;
    parseEntity(scanner: Scanner, curr: { code: number; value: string | number }) {
      const entity: RawEntity = { type: String(curr.value), groups: [] };
      curr = scanner.next();
      while (!scanner.isEOF() && curr.code !== 0) {
        if (curr.code === 8) entity.layer = String(curr.value);
        else if (curr.code === 62) entity.colorIndex = Number(curr.value);
        entity.groups.push([curr.code, curr.value]);
        curr = scanner.next();
      }
      return entity;
    }
  };
}

/**
 * Counts the entity types in the ENTITIES section, walking the file two lines at a time
 * (a group code, then its value) so a value that looks like a code is never misread.
 */
export function countEntities(text: string): Record<string, number> {
  const counts: Record<string, number> = {};
  let at = 0;
  let inEntities = false;
  let wasSection = false;
  const line = () => {
    const end = text.indexOf("\n", at);
    const s = text.slice(at, end < 0 ? text.length : end).trim();
    at = end < 0 ? text.length : end + 1;
    return s;
  };
  while (at < text.length) {
    const code = line();
    const value = line();
    if (code !== "0" && code !== "2") continue;
    if (code === "2" && wasSection) inEntities = value === "ENTITIES";
    wasSection = code === "0" && value === "SECTION";
    if (code !== "0") continue;
    if (value === "ENDSEC") inEntities = false;
    else if (inEntities) counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

export function readDxf(text: string): { ok: true; doc: ParsedDxf } | { ok: false; error: string } {
  if (text.startsWith("AutoCAD Binary DXF")) return { ok: false, error: BINARY_MESSAGE };
  if (!/^\s*0\s*\r?\n\s*SECTION/.test(text.slice(0, 4096)) && !/\n\s*0\s*\r?\n\s*SECTION/.test(text.slice(0, 65536)))
    return { ok: false, error: NOT_DXF_MESSAGE };
  const parser = new DxfParser();
  for (const name of RAW) parser.registerEntityHandler(rawHandler(name) as never);
  let doc: IDxf | null;
  // Entity types dxf-parser skips are counted instead (countEntities).
  try {
    doc = parser.parseSync(text);
  } catch {
    doc = null;
  }
  if (!doc) return { ok: false, error: NOT_DXF_MESSAGE };
  return {
    ok: true,
    doc: {
      ...doc,
      entities: doc.entities ?? [],
      blocks: doc.blocks ?? {},
      tables: doc.tables ?? ({} as IDxf["tables"]),
      counts: countEntities(text),
    },
  };
}
