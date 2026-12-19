import { describe, expect, it } from "vitest";
import { ONE_REQUEST_BYTES, putFile, putPack, UploadError, type UploadIo } from "./uploadPieces";

const PIECE = 8 * 1024 * 1024;

/** A server that keeps what it is sent. `fail` answers with an error before taking a PUT. */
function server(fail: (put: number) => UploadError | null = () => null, failPost: typeof fail = () => null) {
  const puts: { url: string; size: number; type: string }[] = [];
  const posts: { url: string; body: unknown }[] = [];
  const waits: number[] = [];
  const io: UploadIo = {
    async put(url, blob, type, progress) {
      puts.push({ url, size: blob.size, type });
      progress(blob.size / 2);
      const e = fail(puts.length);
      if (e) throw e;
      progress(blob.size);
      const n = new URL(url, "https://portal.test").searchParams.get("part");
      return JSON.stringify(n ? { partNumber: Number(n), etag: `e${n}` } : { ok: true });
    },
    async post(url, body) {
      posts.push({ url, body });
      const e = failPost(posts.length);
      if (e) throw e;
      return JSON.stringify(url.endsWith("?uploads") ? { uploadId: "a/b", pieceBytes: PIECE } : { ok: true });
    },
    wait: async (ms) => void waits.push(ms),
  };
  return { io, puts, posts, waits };
}
const blob = (n: number) => new Blob([new Uint8Array(n)]);
const lost = () => new UploadError("Upload failed: network error", 0);

describe("putFile", () => {
  it("tries again after a dropped connection or a server error, waiting longer each time", async () => {
    const s = server((n) => (n === 1 ? lost() : n === 2 ? new UploadError("busy", 503) : null));
    await putFile("/x", blob(4), "image/png", () => {}, s.io);
    expect(s.puts.length).toBe(3);
    expect(s.waits[1]).toBeGreaterThan(s.waits[0]);
  });

  it("does not try again when the server refuses the file", async () => {
    const s = server(() => new UploadError("already published", 409));
    await expect(putFile("/x", blob(4), "image/png", () => {}, s.io)).rejects.toThrow("already published");
    expect(s.puts.length).toBe(1);
  });

  it("gives up after four tries with the last error", async () => {
    const s = server(lost);
    await expect(putFile("/x", blob(4), "image/png", () => {}, s.io)).rejects.toThrow("network error");
    expect(s.puts.length).toBe(4);
  });
});

describe("putPack", () => {
  it("sends a small pack as one request", async () => {
    const s = server();
    await putPack("/t/tiles.bin", blob(ONE_REQUEST_BYTES), () => {}, s.io);
    expect(s.puts).toEqual([{ url: "/t/tiles.bin", size: ONE_REQUEST_BYTES, type: "application/octet-stream" }]);
    expect(s.posts).toEqual([]);
  });

  it("sends a bigger one in the pieces the server asks for, then finishes it", async () => {
    const s = server();
    await putPack("/t/tiles.bin", blob(2 * PIECE + 5), () => {}, s.io);
    expect(s.puts.map((p) => [p.url, p.size])).toEqual([
      ["/t/tiles.bin?uploadId=a%2Fb&part=1", PIECE],
      ["/t/tiles.bin?uploadId=a%2Fb&part=2", PIECE],
      ["/t/tiles.bin?uploadId=a%2Fb&part=3", 5],
    ]);
    expect(s.posts).toEqual([
      { url: "/t/tiles.bin?uploads", body: undefined },
      {
        url: "/t/tiles.bin?uploadId=a%2Fb",
        body: { parts: [1, 2, 3].map((n) => ({ partNumber: n, etag: `e${n}` })) },
      },
    ]);
  });

  it("asks again when the start or the finish gets no answer", async () => {
    const s = server(undefined, (n) => (n === 1 || n === 3 ? lost() : null));
    await putPack("/t/tiles.bin", blob(PIECE + 5), () => {}, s.io);
    expect(s.puts.length).toBe(2);
    expect(s.posts.map((p) => p.url)).toEqual([
      "/t/tiles.bin?uploads",
      "/t/tiles.bin?uploads",
      "/t/tiles.bin?uploadId=a%2Fb",
      "/t/tiles.bin?uploadId=a%2Fb",
    ]);
  });

  it("sends only the lost piece again, and progress ends at the whole size", async () => {
    const s = server((n) => (n === 2 ? lost() : null));
    const seen: number[] = [];
    await putPack("/t/tiles.bin", blob(2 * PIECE + 5), (sent) => seen.push(sent), s.io);
    expect(s.puts.map((p) => p.url.slice(-1))).toEqual(["1", "2", "2", "3"]);
    expect(seen.at(-1)).toBe(2 * PIECE + 5);
  });
});
