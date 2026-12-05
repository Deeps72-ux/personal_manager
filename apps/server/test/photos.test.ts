/** PHOTO → draft cards: the HTTP route and the local Ollama adapter. */
import { describe, expect, it } from "vitest";
import type { PhotoCard } from "@pm/shared";
import { loadConfig } from "../src/config.ts";
import { buildContainer } from "../src/container.ts";
import { OllamaPhotoReader, parseAnswer } from "../src/adapters/ollama/ollama-photo-reader.ts";
import { ReaderUnavailableError } from "../src/domain/errors.ts";
import type { PhotoReader } from "../src/ports/services.ts";
import { FakeClock, PlainHasher } from "./helpers.ts";

describe("photo reader", () => {
  function photoContainer(reader: PhotoReader) {
    const config = { ...loadConfig({}), dbPath: ":memory:" };
    return buildContainer(config, { clock: new FakeClock(), hasher: new PlainHasher(), photoReader: reader });
  }
  const signUp = async (c: ReturnType<typeof photoContainer>) => (await c.useCases.signUp.execute({ username: "photo", password: "password123" })).token;
  const post = (app: ReturnType<typeof photoContainer>["app"], token: string, body: unknown) =>
    app.request("/api/photos/read", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

  it("POST /api/photos/read answers the reader's cards; reader down = 503 reader_unavailable", async () => {
    const cards: PhotoCard[] = [{ title: "Buy milk", description: null, mode: "sync" }];
    let fail = false;
    const c = photoContainer({
      read: async (img) => {
        if (fail) throw new ReaderUnavailableError();
        expect(img).toBe("aGVsbG8=");
        return cards;
      },
    });
    const token = await signUp(c);
    const ok = await post(c.app, token, { image: "aGVsbG8=" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ cards });
    fail = true;
    const down = await post(c.app, token, { image: "aGVsbG8=" });
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ error: "reader_unavailable" });
    expect((await post(c.app, token, { image: "not base64!" })).status).toBe(400);
    expect((await c.app.request("/api/photos/read", { method: "POST", body: "{}" })).status).toBe(401);
    c.close();
  });

  it("the Ollama adapter sends the photo to localhost with a JSON schema and cleans the answer", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) });
      const content = JSON.stringify({ tasks: [{ title: "Call mom; tonight", description: "  ", mode: "async" }, { title: " ", description: "", mode: "sync" }] });
      return new Response(JSON.stringify({ message: { content } }), { status: 200 });
    }) as unknown as typeof fetch;
    const reader = new OllamaPhotoReader({ url: "http://127.0.0.1:11434/", model: "qwen2.5vl:3b", timeoutMs: 1000 }, fakeFetch);
    expect(await reader.read("abc")).toEqual([{ title: "Call mom, tonight", description: null, mode: "async" }]);
    expect(calls[0]!.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(calls[0]!.body).toMatchObject({ model: "qwen2.5vl:3b", stream: false });
    expect((calls[0]!.body.messages as { images?: string[] }[])[1]!.images).toEqual(["abc"]);

    const missing = new OllamaPhotoReader({ url: "http://x", model: "m", timeoutMs: 1000 }, (async () => new Response("no model", { status: 404 })) as unknown as typeof fetch);
    await expect(missing.read("abc")).rejects.toThrow(/ollama pull m/);
    const down = new OllamaPhotoReader({ url: "http://x", model: "m", timeoutMs: 1000 }, (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    await expect(down.read("abc")).rejects.toBeInstanceOf(ReaderUnavailableError);
  });

  it("parseAnswer never trusts the model: bad JSON or shapes give no cards; repeats are dropped", () => {
    expect(parseAnswer("not json")).toEqual([]);
    expect(parseAnswer(JSON.stringify({ nope: 1 }))).toEqual([]);
    const same = { title: "A", description: "", mode: "sync" };
    expect(parseAnswer(JSON.stringify({ tasks: [same, same, { title: "B", mode: "weird" }] }))).toEqual([
      { title: "A", description: null, mode: "sync" },
      { title: "B", description: null, mode: "sync" },
    ]);
  });
});
