/*
 * Sending files from the Manage page, with upload progress, and trying again when the connection
 * drops. A tile pack over 8 MB, and every video, goes up in pieces (src/server/uploadPieces.ts),
 * so a drop costs one piece and not the whole file.
 */

/** A refused or failed request. `status` is 0 when there was no answer at all. */
export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Progress = (sent: number) => void;
export type UploadIo = {
  put: (url: string, blob: Blob, type: string, progress: Progress) => Promise<string>;
  post: (url: string, body?: unknown) => Promise<string>;
  wait: (ms: number) => Promise<void>;
};

const BYTES = "application/octet-stream";
/** A tile pack up to this size goes up as one request. */
export const ONE_REQUEST_BYTES = 8 * 1024 * 1024;
/** Waits before the second, third and fourth try. */
const WAITS_MS = [1000, 4000, 10_000];

const browser: UploadIo = {
  // XMLHttpRequest, because fetch can't report upload progress.
  put: (url, blob, type, progress) =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      xhr.setRequestHeader("content-type", type);
      xhr.upload.onprogress = (e) => progress(e.loaded);
      xhr.onload = () =>
        xhr.status >= 200 && xhr.status < 300
          ? resolve(xhr.responseText)
          : reject(new UploadError(xhr.responseText || `Upload failed (${xhr.status})`, xhr.status));
      xhr.onerror = () => reject(new UploadError("Upload failed: network error", 0));
      xhr.send(blob);
    }),
  async post(url, body) {
    const res = await fetch(url, {
      method: "POST",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }).catch(() => {
      throw new UploadError("Upload failed: network error", 0);
    });
    const text = await res.text();
    if (!res.ok) throw new UploadError(text || `Upload failed (${res.status})`, res.status);
    return text;
  },
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** No answer, or a server that is busy or broke: worth another try. A refusal is not. */
const mayPass = (e: unknown) =>
  e instanceof UploadError && (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500);

/** Runs one request, up to four times. Only for requests that are harmless to send twice. */
async function persist(io: UploadIo, request: () => Promise<string>) {
  for (let tries = 0; ; tries++) {
    try {
      return await request();
    } catch (e) {
      if (tries >= WAITS_MS.length || !mayPass(e)) throw e;
      await io.wait(WAITS_MS[tries]);
    }
  }
}

/** PUTs one file (or piece) and returns the answer. */
export const putFile = (url: string, blob: Blob, type: string, progress: Progress, io = browser) =>
  persist(io, () => {
    progress(0);
    return io.put(url, blob, type, progress);
  });

/** Sends a file in pieces of the size the server asks for. */
export async function putInPieces(url: string, blob: Blob, progress: Progress, io = browser) {
  const { uploadId, pieceBytes } = JSON.parse(await persist(io, () => io.post(`${url}?uploads`))) as {
    uploadId: string;
    pieceBytes: number;
  };
  const upload = `${url}?uploadId=${encodeURIComponent(uploadId)}`;
  const parts: { partNumber: number; etag: string }[] = [];
  for (let n = 1, at = 0; at < blob.size; n++, at += pieceBytes) {
    const reply = await putFile(
      `${upload}&part=${n}`,
      blob.slice(at, at + pieceBytes),
      BYTES,
      (sent) => progress(at + sent),
      io,
    );
    parts.push(JSON.parse(reply) as { partNumber: number; etag: string });
  }
  await persist(io, () => io.post(upload, { parts }));
}

/** Sends a tile pack: a small one as one request, a bigger one in pieces. */
export async function putPack(url: string, blob: Blob, progress: Progress, io = browser) {
  if (blob.size <= ONE_REQUEST_BYTES) await putFile(url, blob, BYTES, progress, io);
  else await putInPieces(url, blob, progress, io);
}
