import assert from "node:assert/strict";
import test from "node:test";

test("settings last for the visit when the browser blocks site data", async () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("denied", "SecurityError");
    },
  });
  const { store } = await import("../web/shared/store.ts");
  assert.equal(store.getItem("frequency"), null);
  store.setItem("frequency", "14.074");
  assert.equal(store.getItem("frequency"), "14.074");
  store.removeItem("frequency");
  assert.equal(store.getItem("frequency"), null);
});

test("a change that cannot be saved still counts for the visit", async () => {
  const saved = new Map([
    ["frequency", "7.074"],
    ["station", "KO26"],
  ]);
  let full = true;
  const change = (act: () => void) => {
    if (full) throw new DOMException("full", "QuotaExceededError");
    act();
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => change(() => saved.set(key, value)),
      removeItem: (key: string) => change(() => saved.delete(key)),
    },
  });
  const { store } = await import("../web/shared/store.ts");
  store.setItem("frequency", "21.074");
  store.removeItem("station");
  assert.equal(store.getItem("frequency"), "21.074");
  // The old value must not come back.
  assert.equal(store.getItem("station"), null);
  full = false;
  store.setItem("frequency", "14.074");
  assert.equal(saved.get("frequency"), "14.074");
  // Another tab's change shows again.
  saved.set("frequency", "10.136");
  assert.equal(store.getItem("frequency"), "10.136");
});
