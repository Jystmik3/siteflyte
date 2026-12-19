// One file sent to R2 in pieces: start, PUT each piece, then finish with the list of pieces.
//
//   POST <file>?uploads                   → { uploadId, pieceBytes }
//   PUT  <file>?uploadId=…&part=n         one piece → { partNumber, etag }; a lost one is sent again
//   POST <file>?uploadId=…  { parts }     puts them together; asking twice is harmless
//   DELETE <file>                         gives the upload up
//
// Used for videos (src/server/panoramas.ts) and for the tile packs of panoramas and plans: a
// dropped connection costs one piece, and a file over Cloudflare's 100 MB a request still goes
// up. The upload's id is kept on the item's row while it is under way, and only that upload is
// taken: starting again aborts the one before. The caller has checked who is asking and that the
// item is not ready.
import { readJson } from "./http";

type Env = { DB: D1Database; files: R2Bucket };
type Problem = { message: string; status: number };

/** A tile pack's pieces: all this size but the last. R2 takes no smaller than 5 MB. */
export const PIECE_BYTES = 8 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024;

export type PieceRules = {
  contentType: string;
  pieceBytes: number;
  maxParts: number;
  /** Why piece `n` of `size` bytes can't be stored, or null when it can. */
  pieceProblem: (n: number, size: number) => Problem | null;
  /** Why the finished file can't be kept, or null when it can. */
  fileProblem: (size: number) => Problem | null;
  /** Said when the upload isn't the one on the row. */
  goneMessage: string;
};

/** The rules for a tile pack of `total` bytes: every piece must be exactly the size it should be. */
export function packRules(total: number): PieceRules {
  const maxParts = Math.ceil(total / PIECE_BYTES);
  return {
    contentType: "application/octet-stream",
    pieceBytes: PIECE_BYTES,
    maxParts,
    pieceProblem: (n, size) => {
      if (!Number.isInteger(n) || n < 1 || n > maxParts) return { message: "Bad part number", status: 400 };
      if (!size) return { message: "Length required", status: 411 };
      const want = n < maxParts ? PIECE_BYTES : total - (maxParts - 1) * PIECE_BYTES;
      return size === want ? null : { message: "The tiles don't match their index", status: 400 };
    },
    fileProblem: (size) => (size === total ? null : { message: "The tiles don't match their index", status: 400 }),
    goneMessage: "This upload was canceled or started again. Upload the file again.",
  };
}

/** A file sent as one request, not as one of its pieces. */
export const isWholePut = (request: Request) =>
  request.method === "PUT" && !new URL(request.url).searchParams.has("uploadId");

/** The file an item's open upload belongs to: the video of a video, else the tile pack. */
export const piecesFile = (kind: unknown) => (kind === "video" ? "video.mp4" : "tiles.bin");

/**
 * Gives up a multipart upload, so R2 drops the pieces it holds. One that is already finished,
 * aborted or unknown is not an error: there is nothing left to drop.
 */
export async function abortUpload(env: { files: R2Bucket }, k: string, uploadId: string | null) {
  if (!uploadId) return false;
  try {
    await env.files.resumeMultipartUpload(k, uploadId).abort();
    return true;
  } catch {
    return false;
  }
}

export async function handlePieces(
  request: Request,
  env: Env,
  k: string,
  item: { table: "panoramas" | "overlays"; id: string; uploadId: string | null },
  rules: PieceRules,
): Promise<Response> {
  const url = new URL(request.url);
  const remember = (uploadId: string | null) =>
    env.DB.prepare(`UPDATE ${item.table} SET upload_id = ? WHERE id = ? AND ready = 0`).bind(uploadId, item.id).run();
  if (request.method === "DELETE") {
    const aborted = await abortUpload(env, k, item.uploadId);
    await remember(null);
    return json({ ok: true, aborted });
  }
  if (request.method === "POST" && url.searchParams.has("uploads")) {
    await abortUpload(env, k, item.uploadId);
    const upload = await env.files.createMultipartUpload(k, { httpMetadata: { contentType: rules.contentType } });
    await remember(upload.uploadId);
    return json({ uploadId: upload.uploadId, pieceBytes: rules.pieceBytes });
  }
  const uploadId = url.searchParams.get("uploadId");
  if (!uploadId) return text("Expected uploadId", 400);
  if (uploadId !== item.uploadId) {
    // Finished already, and only the answer was lost: the page asks again and gets the same one.
    const stored = request.method === "POST" && !item.uploadId ? await env.files.head(k) : null;
    return stored && !rules.fileProblem(stored.size) ? json({ ok: true }) : text(rules.goneMessage, 409);
  }
  const upload = env.files.resumeMultipartUpload(k, uploadId);
  if (request.method === "PUT") {
    const n = Number(url.searchParams.get("part"));
    const problem = rules.pieceProblem(n, Number(request.headers.get("content-length")));
    if (problem) return text(problem.message, problem.status);
    if (!request.body) return text("Length required", 411);
    const part = await upload.uploadPart(n, request.body);
    return json({ partNumber: part.partNumber, etag: part.etag });
  }
  if (request.method === "POST") {
    const body = await readJson(request, MAX_JSON_BYTES);
    if (body instanceof Response) return body;
    const parts = (body as { parts?: unknown } | null)?.parts;
    const ok =
      Array.isArray(parts) &&
      parts.length > 0 &&
      parts.length <= rules.maxParts &&
      parts.every(
        (p) =>
          p && Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= rules.maxParts && typeof p.etag === "string",
      );
    if (!ok) return text("Bad parts", 400);
    const obj = await upload.complete(parts as R2UploadedPart[]);
    await remember(null);
    const problem = rules.fileProblem(obj.size);
    if (problem) {
      await env.files.delete(k);
      return text(problem.message, problem.status);
    }
    return json({ ok: true });
  }
  return text("Method not allowed", 405);
}

function json(data: unknown) {
  return Response.json(data, { headers: { "cache-control": "no-store" } });
}

function text(message: string, status: number) {
  return new Response(message, { status, headers: { "content-type": "text/plain" } });
}
