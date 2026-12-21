// Reads a DXF off the page's main thread: read → flatten → strays. A large drawing takes a
// few seconds, and the Manage page stays usable meanwhile.
//   in:  { text }
//   out: { type: "progress", step: "reading" | "drawing" }, then
//        { type: "done", linework, meta } or { type: "error", error }
import { processDxf } from "./process";

self.onmessage = (event: MessageEvent<{ text: string }>) => {
  const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
  try {
    post(processDxf(event.data.text, (step) => post({ type: "progress", step })));
  } catch {
    post({ type: "error", error: "This drawing couldn't be read." });
  }
};
