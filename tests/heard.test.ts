import assert from "node:assert/strict";
import test from "node:test";
import { contacts, heardSlot, outline } from "../web/weather/heard.ts";

const csv = '7,"JO","KO",12\n7,"KO","PM",3\n7,"JO","PM",40\n14,"FN","KO",31\n7,"PM","PM",5\n';

test("only links with the station's own field on the tuned band are shown", () => {
  assert.deepEqual(contacts(csv)(7.074, "KO26"), [
    { field: "JO", count: 12 },
    { field: "PM", count: 3 },
  ]);
  // Bands carry the whole megahertz of their frequency. 14.2 MHz still belongs to 20 m.
  assert.deepEqual(contacts(csv)(14.2, "KO"), [{ field: "FN", count: 31 }]);
  assert.deepEqual(contacts(csv)(28.074, "KO26"), []);
  assert.deepEqual(contacts("")(7.074, "KO26"), []);
});
test("a slot is requested once its reports have had time to arrive", () => {
  const at = (minute: number) => Date.UTC(2026, 11, 22, 9, minute);
  assert.equal(heardSlot(at(15)), at(0));
  assert.equal(heardSlot(at(16)), at(10));
});
test("a field outline closes around its 20 by 10 degrees", () => {
  const points = outline("KO");
  assert.deepEqual(points[0], points.at(-1));
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  assert.deepEqual([Math.min(...lats), Math.max(...lats)], [50, 60]);
  assert.deepEqual([Math.min(...lons), Math.max(...lons)], [20, 40]);
});
