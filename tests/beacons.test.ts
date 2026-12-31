import assert from "node:assert/strict";
import test from "node:test";
import { beacons, scheduled } from "../web/layers/schedule.ts";
import { station } from "../web/shared/geo.ts";

test("the beacon turns follow the published schedule", () => {
  const at = (stamp: string, mhz: number) =>
    scheduled(Date.parse(`2026-12-26T${stamp}Z`), mhz)?.call;
  assert.equal(at("00:00:00", 14.1), "4U1UN");
  assert.equal(at("00:00:10", 14.074), "VE8AT");
  assert.equal(at("00:02:59", 14.1), "YV5B");
  // Each beacon steps up one band after ten seconds.
  assert.equal(at("00:00:10", 18.11), "4U1UN");
  assert.equal(at("00:00:49", 28.2), "4U1UN");
  assert.equal(at("00:00:00", 18.11), "YV5B");
  // The turns repeat every three minutes.
  assert.equal(at("12:33:00", 14.1), "4U1UN");
  assert.equal(at("00:00:00", 7.074), undefined);
  assert.equal(at("00:00:00", 10.136), undefined);
});
test("every beacon has a valid place", () => {
  assert.equal(beacons.length, 18);
  for (const { grid } of beacons) assert.ok(station(grid));
});
