const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "content-type": "text/plain" } });

/** Bound the raw bytes before decoding. Streaming decoding keeps signed UTF-8 intact. */
export async function readBoundedText(request: Request, maxBytes: number): Promise<string | Response> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return text("Too large", 413);
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        return text("Too large", 413);
      }
      body += decoder.decode(value, { stream: true });
    }
  } catch {
    return text("Could not read request body", 400);
  } finally {
    reader.releaseLock();
  }
}
