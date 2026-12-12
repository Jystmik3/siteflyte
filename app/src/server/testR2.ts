// For tests only: an R2 bucket stand-in held in memory. It covers what the flight code uses:
// get (with a range), head, put, delete, list (prefix, delimiter, pages) and multipart uploads.
// `fail` lets a test make the next calls of one operation throw.

type Stored = { bytes: Uint8Array; uploaded: Date; type?: string };
type Upload = { key: string; parts: Map<number, Uint8Array>; type?: string };

const GONE = "The specified multipart upload does not exist. (10024)";

async function bytesOf(value: unknown): Promise<Uint8Array> {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(await new Response(value as BodyInit).arrayBuffer());
}

export function testR2(pageSize = 1000) {
  const store = new Map<string, Stored>();
  const uploads = new Map<string, Upload>();
  /** How often each operation ran, and how many of its next calls throw. */
  const calls: Record<string, number> = {};
  const fail: Record<string, number> = {};
  const ran = (op: string) => {
    calls[op] = (calls[op] ?? 0) + 1;
    if ((fail[op] ?? 0) > 0) {
      fail[op]--;
      throw new Error(`${op} failed (test)`);
    }
  };
  let ids = 0;

  const view = (key: string, o: Stored, bytes = o.bytes) => ({
    key,
    size: o.bytes.byteLength,
    uploaded: o.uploaded,
    httpMetadata: { contentType: o.type },
    body: new Response(bytes as BodyInit).body,
    arrayBuffer: async () => bytes.slice().buffer,
    text: async () => new TextDecoder().decode(bytes),
    json: async () => JSON.parse(new TextDecoder().decode(bytes)),
  });

  const upload = (key: string, uploadId: string) => ({
    key,
    uploadId,
    async uploadPart(n: number, body: unknown) {
      ran("uploadPart");
      const u = uploads.get(uploadId);
      if (!u || u.key !== key) throw new Error(`uploadPart: ${GONE}`);
      const bytes = await bytesOf(body);
      u.parts.set(n, bytes);
      return { partNumber: n, etag: `etag-${uploadId}-${n}-${bytes.byteLength}` };
    },
    async complete(parts: { partNumber: number; etag: string }[]) {
      ran("complete");
      const u = uploads.get(uploadId);
      if (!u || u.key !== key) throw new Error(`completeMultipartUpload: ${GONE}`);
      const pieces = parts.map((p) => u.parts.get(p.partNumber) ?? new Uint8Array());
      const bytes = new Uint8Array(pieces.reduce((s, p) => s + p.byteLength, 0));
      let at = 0;
      for (const p of pieces) {
        bytes.set(p, at);
        at += p.byteLength;
      }
      uploads.delete(uploadId);
      store.set(key, { bytes, uploaded: new Date(), type: u.type });
      return { key, size: bytes.byteLength };
    },
    async abort() {
      ran("abort");
      if (!uploads.delete(uploadId)) throw new Error(`abortMultipartUpload: ${GONE}`);
    },
  });

  const files = {
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      ran("get");
      const o = store.get(key);
      if (!o) return null;
      const r = options?.range;
      return view(key, o, r ? o.bytes.slice(r.offset, r.offset + r.length) : o.bytes);
    },
    async head(key: string) {
      ran("head");
      const o = store.get(key);
      return o ? { key, size: o.bytes.byteLength, uploaded: o.uploaded, httpMetadata: { contentType: o.type } } : null;
    },
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      ran("put");
      const bytes = await bytesOf(value);
      store.set(key, { bytes, uploaded: new Date(), type: options?.httpMetadata?.contentType });
      return { key, size: bytes.byteLength };
    },
    async delete(keys: string | string[]) {
      ran("delete");
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(options: { prefix?: string; cursor?: string; limit?: number; delimiter?: string } = {}) {
      ran("list");
      const prefix = options.prefix ?? "";
      const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const folders = new Set<string>();
      const keys: string[] = [];
      for (const k of all) {
        const cut = options.delimiter ? k.indexOf(options.delimiter, prefix.length) : -1;
        if (cut >= 0) folders.add(k.slice(0, cut + 1));
        else keys.push(k);
      }
      const size = Math.min(options.limit ?? pageSize, pageSize);
      const from = options.cursor ? Number(options.cursor) : 0;
      const page = keys.slice(from, from + size);
      const truncated = from + size < keys.length;
      return {
        objects: page.map((k) => ({ key: k, size: store.get(k)!.bytes.byteLength, uploaded: store.get(k)!.uploaded })),
        delimitedPrefixes: from === 0 ? [...folders] : [],
        truncated,
        cursor: truncated ? String(from + size) : undefined,
      };
    },
    async createMultipartUpload(key: string, options?: { httpMetadata?: { contentType?: string } }) {
      ran("createMultipartUpload");
      const uploadId = `upload-${++ids}`;
      uploads.set(uploadId, { key, parts: new Map(), type: options?.httpMetadata?.contentType });
      return upload(key, uploadId);
    },
    resumeMultipartUpload: (key: string, uploadId: string) => upload(key, uploadId),
  };

  return {
    files: files as unknown as R2Bucket,
    store,
    uploads,
    calls,
    fail,
    /** Puts an object straight into the bucket, optionally as if uploaded some days ago. */
    seed(key: string, value: string | Uint8Array, daysAgo = 0) {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
      store.set(key, { bytes, uploaded: new Date(Date.now() - daysAgo * 86_400_000) });
    },
    keys: (prefix = "") => [...store.keys()].filter((k) => k.startsWith(prefix)).sort(),
  };
}
