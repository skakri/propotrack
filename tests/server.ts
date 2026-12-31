import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import worker from "../worker/index.ts";

// As much of KV as the Worker uses, with the keys it asked for. Values are text or JSON.
export function fakeKv(values: Record<string, unknown> = {}) {
  type Entry = { value: string; metadata: { time: number } | null };
  const store = new Map<string, Entry>();
  for (const [key, value] of Object.entries(values))
    store.set(key, {
      value: typeof value === "string" ? value : JSON.stringify(value),
      metadata: key.includes("/") ? { time: Number(key.split("/")[1]) } : null,
    });
  const puts: string[] = [];
  const gets: string[] = [];
  let checks = 0;
  const WEATHER = {
    async put(
      key: string,
      body: string | ArrayBuffer,
      options: { metadata: { time: number }; expirationTtl?: number },
    ) {
      // Only the archive may expire.
      assert.equal(options.expirationTtl, key.includes("/") ? 108000 : undefined);
      puts.push(key);
      store.set(key, { value: await new Response(body).text(), metadata: options.metadata });
    },
    async get(key: string, type: "json" | "arrayBuffer") {
      gets.push(key);
      const entry = store.get(key);
      return entry ? new Response(entry.value)[type]() : null;
    },
    async getWithMetadata(key: string) {
      checks++;
      const entry = store.get(key);
      return {
        value: entry ? new Response(entry.value).body : null,
        metadata: entry?.metadata ?? null,
      };
    },
  };
  const json = (key: string) => JSON.parse(store.get(key)?.value ?? "null");
  return {
    env: { WEATHER: WEATHER as unknown as KVNamespace },
    puts,
    gets,
    json,
    reads: () => gets.length + checks,
  };
}

// The edge cache, by address. Node has none.
export function fakeCaches(t: TestContext) {
  const store = new Map<string, Response>();
  const cache = {
    async match(request: Request) {
      return store.get(request.url)?.clone();
    },
    async put(request: Request, response: Response) {
      store.set(request.url, response);
    },
  };
  Object.assign(globalThis, { caches: { default: cache } });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return store;
}

// Asks the Worker like a browser does.
export const ask = (path: string, env: { WEATHER: KVNamespace }, method = "GET") => {
  const url = `https://example.test/api/${path}`;
  const request = new Request<unknown, IncomingRequestCfProperties>(url, { method });
  return worker.fetch(request, env, { waitUntil() {} } as unknown as ExecutionContext);
};
