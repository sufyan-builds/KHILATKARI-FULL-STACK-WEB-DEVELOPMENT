import { expect, it } from "vitest";
import { Login, readBody } from "../src/schemas";

const streamed = (chunks: number) => {
  let sent = 0;
  const body = new ReadableStream({ pull(c) { if (sent++ < chunks) c.enqueue(new Uint8Array(1024).fill(32)); else c.close(); } }, { highWaterMark: 0 });
  return { req: new Request("https://x.test/", { method: "POST", body, headers: { "content-type": "application/json" } }), sent: () => sent };
};

it("stops reading a body without a Content-Length once it is too large", async () => {
  const s = streamed(1000);
  await expect(readBody(s.req, Login, 8 * 1024)).rejects.toMatchObject({ status: 413 });
  expect(s.sent()).toBeLessThan(20);
});

it("reads text that is split in the middle of a character", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ username: "حفصہ", password: "x" }));
  const body = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
  const r = await readBody(new Request("https://x.test/", { method: "POST", body, headers: { "content-type": "application/json" } }), Login);
  expect(r.username).toBe("حفصہ");
});
