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
