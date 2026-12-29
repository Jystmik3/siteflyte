import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

/*
 * pdf.js fetches some of its parts by name only when a PDF needs them: the decoders for scanned
 * images (JBIG2 and fax) and JPEG 2000, a CMYK color profile and character maps. Without them it leaves those parts of a page out and says so only in the console, so a
 * plan could lose its scan or its colors (WET-106).
 *
 * This serves those files, straight from the installed package, at /pdfjs/<version>/<folder>/,
 * in dev and in the build. src/client/lib/overlay.ts passes the addresses to pdf.js. The version
 * is in the address so browsers can keep the files (public/_headers).
 */
// Not its standard_fonts: browsers have their own, and those carry a different license.
const FOLDERS = ["wasm", "iccs", "cmaps"];
// Runs scripts inside PDFs, which this app never does.
const NOT_NEEDED = /^quickjs-eval\./;

const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

/** "pdfjs/<version>/wasm/jbig2.wasm" → its place on disk. */
export function pdfjsFiles(): Map<string, string> {
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
  const files = new Map<string, string>();
  for (const folder of FOLDERS)
    for (const name of readdirSync(path.join(root, folder)))
      if (!NOT_NEEDED.test(name)) files.set(`pdfjs/${version}/${folder}/${name}`, path.join(root, folder, name));
  return files;
}

const TYPES: Record<string, string> = { ".wasm": "application/wasm", ".js": "text/javascript" };

export function pdfjsFilesPlugin(): Plugin {
  const files = pdfjsFiles();
  return {
    name: "siteflyte-pdfjs-files",
    applyToEnvironment: (env) => env.name === "client",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get((req.url ?? "").split("?")[0].slice(1));
        if (!file) return next();
        res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
    },
  };
}
