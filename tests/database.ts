import type { TestContext } from "node:test";

// As much of IndexedDB as idb-keyval uses. It opens the database once, so all tests share it.
const stored = new Map<string, unknown>();
// With `closed` it opens only when the returned function is called.
export function fakeDatabase(t: TestContext, closed = false) {
  stored.clear();
  let open = () => {};
  const answer = (result?: unknown) => {
    const request: Record<string, unknown> = { result };
    queueMicrotask(() => ((request.onsuccess ?? request.oncomplete) as () => void)?.());
    return request;
  };
  const objectStore = () => ({
    transaction: answer(),
    get: (key: string) => answer(stored.get(key)),
    put: (value: unknown, key: string) => void stored.set(key, value),
  });
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        const database = { transaction: () => ({ objectStore }) };
        if (!closed) return answer(database);
        const request: Record<string, unknown> = { result: database };
        open = () => (request.onsuccess as () => void)();
        return request;
      },
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "indexedDB"));
  return () => open();
}
