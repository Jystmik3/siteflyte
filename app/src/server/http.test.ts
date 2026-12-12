import { expect, it } from "vitest";
import { readBoundedText } from "./http";

it("decodes a signed UTF-8 body across stream boundaries", async () => {
  const bytes = new TextEncoder().encode('"é"');
  const body = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 2)); c.enqueue(bytes.slice(2)); c.close(); } });
  const request = new Request("https://example.test", { method: "POST", body, duplex: "half" } as RequestInit);
  expect(await readBoundedText(request, 4)).toBe('"é"');
});

it("cancels as soon as the byte limit is exceeded without a length header", async () => {
  let canceled = false;
  const body = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode("éé")); },
    cancel() { canceled = true; },
  });
  const request = new Request("https://example.test", { method: "POST", body, duplex: "half" } as RequestInit);
  const result = await readBoundedText(request, 3);
  expect(result).toBeInstanceOf(Response);
  expect((result as Response).status).toBe(413);
  expect(canceled).toBe(true);
});
