import assert from "node:assert/strict";
import test from "node:test";
import { mapLink, parseLink } from "../web/share/links.ts";
import { bands } from "../web/shared/bands.ts";
import { project, rim, station } from "../web/shared/geo.ts";

const site = "https://propo.yl3ask.radio/";
const read = (value: string) => parseLink(new URL(value, site));
test("preset links use the fragment and round-trip all ten bands", () => {
  for (const [band, mhz] of bands) {
    const state = { grid: "KO26", to: "FN31PR", mhz };
    const link = mapLink(`${site}?tracking=old#unused`, state);
    assert.equal(link, `${site}#grid=KO26&to=FN31PR&band=${band}m`);
    assert.deepEqual(read(link), { state, invalid: [] });
  }
});
test("explicit MHz wins and date/time is independent of browser timezone", () => {
  const state = { grid: "KO26AX", mhz: 7.123, time: Date.UTC(2026, 11, 20, 10, 15) };
  for (const s of [
    "time=2026-12-20T12:15:00+02:00",
    "date=2026-12-20&time=10:15",
    "time=2026-12-20T10:15Z",
  ]) {
    assert.deepEqual(read(`?grid=ko26ax&band=15&freq=7.123&${s}`).state, state);
  }
  assert.deepEqual(read(mapLink(site, state)).state, state);
  assert.equal(read("#time=now").state.time, undefined);
  assert.equal(read("#date=2024-02-29").state.time, Date.UTC(2024, 1, 29));
});
test("invalid settings do not discard valid fields", () => {
  assert.deepEqual(read("#grid=ZZ31&to=1,2&time=2026-02-29&band=40&freq=31"), {
    state: { mhz: 7.074 },
    invalid: ["grid", "to", "freq", "time"],
  });
  for (const time of ["2026-01-01T24:00", "2026-13-01", "bad"])
    assert.deepEqual(read(`#time=${time}`).invalid, ["time"]);
});
test("path endpoints use east and north in kilometres", () => {
  const home = station("JJ00");
  assert.ok(home);
  assert.deepEqual(project(home, home), [0, 0]);
  const [x, y] = project({ lat: 0, lon: 0 }, { lat: 0, lon: 90 });
  assert.equal(x, rim / 2);
  assert.equal(y, 0);
});
