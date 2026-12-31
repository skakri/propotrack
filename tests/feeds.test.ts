import assert from "node:assert/strict";
import test from "node:test";
import { locator, station } from "../web/shared/geo.ts";
import { minute } from "../web/shared/time.ts";
import { dimensions, spacing, viewport } from "../web/shared/viewport.ts";
import { absorption, basis, held, oval, saved, solarSeries } from "../web/weather/feeds.ts";
import { kpAt, kpRows } from "../web/weather/kp.ts";

const time = Date.UTC(2026, 11, 20, 6);
test("Kp intervals use UTC and end at the next three-hour boundary", () => {
  const rows = kpRows(
    JSON.stringify([
      { time_tag: "2026-12-20T06:00:00", kp: 0, observed: "estimated" },
      { time_tag: "2026-12-20T09:00:00", kp: 5, observed: "predicted" },
    ]),
  );
  const kp = (time: number) => kpAt(rows, time);
  assert.equal(kp(time - 1), undefined);
  assert.equal(kp(time)?.kp, 0);
  assert.equal(kp(time + 180 * minute)?.observed, "predicted");
  assert.equal(kp(time + 360 * minute), undefined);
});
test("monthly flux never borrows a different month", () => {
  const solar = solarSeries('[{"time-tag":"2026-12","predicted_f10.7":128.1}]');
  assert.equal(solar(time), 128.1);
  assert.equal(solar(Date.UTC(2027, 0)), undefined);
  // Text would pass for a number until the year chart formats it.
  const mixed = [
    { "time-tag": "2026-12", "predicted_f10.7": "110" },
    { "time-tag": "2027-01", "predicted_f10.7": 108 },
  ];
  const some = solarSeries(JSON.stringify(mixed));
  assert.deepEqual([some(time), some(Date.UTC(2027, 0))], [undefined, 108]);
  // A stored copy only gives way to a series with something in it.
  assert.throws(() => solarSeries('[null,{"time-tag":"2026-12","predicted_f10.7":null}]'));
});
test("D-RAP requires complete rows and a valid time within the previous hour", () => {
  const rows = Array.from({ length: 90 }, (_, i) => `${89 - 2 * i} | ${"1 ".repeat(90)}`);
  const body = `# Product Valid At : 2026-12-20 06:00 UTC\n${rows.join("\n")}`;
  assert.equal(absorption(body, time)?.grid.length, 8100);
  assert.equal(absorption(body, time - 1), undefined);
  assert.equal(absorption(body, time + 60 * minute), undefined);
  assert.equal(absorption(body.slice(0, -5), time), undefined);
});
test("D-RAP names flares, proton events and late data, but not short delays", () => {
  const rows = Array.from({ length: 90 }, (_, i) => `${89 - 2 * i} | ${"0 ".repeat(90)}`);
  const status = (xray: string, proton: string, warning = "") =>
    absorption(
      `# Product Valid At : 2026-12-20 06:00 UTC
#  X-RAY Message : ${xray}
#
#  X-RAY Warning : ${warning}
#
#  Proton Message : ${proton}
#
#  Proton Warning : \n${rows.join("\n")}`,
      time,
    )?.status;
  const [xray, proton] = ["Normal X-ray Background", "Normal Proton Background"];
  const late = (delay: string) => `NO NEW X-RAY FLUX FOR ${delay}`;
  assert.equal(status(xray, proton), undefined);
  assert.equal(status(xray, proton, late("2 MINUTES")), undefined);
  assert.equal(status(xray, proton, late("15 MINUTES")), undefined);
  assert.equal(status(xray, proton, late("16 MINUTES")), "X-ray data late");
  assert.equal(status(xray, proton, late("2 HOURS")), "X-ray data late");
  assert.equal(status("Elevated X-ray Flux", proton), "X-rays above normal");
  assert.equal(status("Elevated X-ray Flux", "Minor Proton Flux"), "Proton absorption");
  assert.equal(status("Moderate X-ray Flux", proton), "Flare absorption");
  assert.equal(status("Severe X-ray Flux", proton, late("20 MINUTES")), "Strong flare");
  assert.equal(status(xray, "Minor Proton Flux"), "Proton absorption");
  assert.equal(status("Strong X-ray Flux", "Strong Proton Flux"), "Flare + proton");
  assert.equal(status("Extreme X-ray Flux", "Strong Proton Flux"), "Strong flare + proton");
});
test("proton absorption outlasts the present, flares do not", () => {
  const hour = 60 * minute;
  // Equinox. The sun is over 90° E at 6 UTC and over 90° W at 18 UTC, give or take 2°.
  const valid = Date.UTC(2026, 2, 20, 6);
  const cell = (lat: number, lon: number) => ((89 - lat) / 2) * 90 + (lon + 178) / 4;
  const cos = (i: number) => {
    const [lat, lon] = [89 - 2 * Math.floor(i / 90), 4 * (i % 90) - 178];
    return Math.max(0, Math.cos((lat * Math.PI) / 180) * Math.cos(((lon - 92) * Math.PI) / 180));
  };
  const flare = Float32Array.from({ length: 8100 }, (_, i) => 20 * cos(i) ** 0.75);
  const both = flare.map((mhz, i) => {
    const polar = Math.abs(89 - 2 * Math.floor(i / 90)) > 60 ? 12 : 0;
    return (mhz ** 1.5 + polar ** 1.5) ** (2 / 3);
  });
  assert.equal(held({ grid: flare, valid, status: "Strong flare" }, valid + hour), undefined);
  const at = (hours: number, status = "Proton absorption") =>
    held({ grid: both, valid, status }, valid + hours * hour);
  const soon = at(1, "Flare + proton");
  assert.equal(soon?.status, "Proton absorption, held");
  assert.equal(soon?.valid, valid);
  // The flare is gone, the polar cap is not.
  assert.equal(soon?.grid[cell(1, 90)], 0);
  assert.ok(Math.abs((soon?.grid[cell(71, 90)] ?? 0) - 12) < 1);
  // A day later the sun is back and absorption, frequency to the power 1.5, is down to a third.
  const day = at(24)?.grid[cell(71, 90)] ?? 0;
  assert.ok(Math.abs((day / 12) ** 1.5 - 10 ** (-24 / 48.47)) < 0.03, `${day}`);
  // Night falls on one side and leaves the other.
  const later = at(12)?.grid ?? [];
  assert.ok(later[cell(71, 90)] < 0.5 * later[cell(71, -90)]);
  assert.equal(at(73), undefined);
});
test("OVATION expires after forecast or observation limits", () => {
  const body = JSON.stringify({
    "Observation Time": new Date(time),
    "Forecast Time": new Date(time + 30 * minute),
    coordinates: Array.from({ length: 360 * 181 }, (_, i) => [
      Math.floor(i / 181),
      (i % 181) - 90,
      i % 181 === 1 ? 5 : 23,
    ]),
  });
  assert.equal(oval(body, time)?.grid[10], 23);
  // NOAA has false aurora on both edges of the southern half: the pole and the equator.
  assert.equal(oval(body, time)?.grid[0], 5);
  assert.equal(oval(body, time)?.grid[359 * 181], 5);
  assert.equal(oval(body, time)?.grid[180], 23);
  assert.equal(oval(body, time)?.grid[90], 0);
  assert.equal(oval(body, time)?.grid[93], 0);
  assert.equal(oval(body, time)?.grid[120], 23);
  assert.equal(oval(body, time + 46 * minute), undefined);
  assert.equal(oval(body, time - 1), undefined);
});
test("station validation and Maidenhead centres", () => {
  for (const grid of ["KO26AA", "AA00AA", "RR99XX", "FN31PR"]) {
    const point = station(grid);
    assert.ok(point);
    assert.equal(locator(point), grid);
  }
  assert.deepEqual(station("KO26"), { lat: 56.5, lon: 25 });
  assert.equal(station("-91,0"), undefined);
  assert.equal(station("ZZ99"), undefined);
});

test("viewport clips the rim, compensates for drag and refines only when zoomed", () => {
  assert.equal(viewport(900, 600, 0, 0, 270), undefined);
  const view = viewport(600, 400, 300, -100, 500);
  assert.deepEqual(view, { left: -1, top: -0.2, width: 1, height: 0.8 });
  assert.deepEqual(dimensions(view), [420, 336]);
});

test("the label names only the sources that shape the map", () => {
  const time = Date.UTC(2026, 11, 21, 12);
  const hour = 60 * minute;
  const live = { flux: 90, effective: true, f2: time - 40 * minute, observed: time };
  assert.equal(basis(live, time), "CCIR, GloTEC 11:20 UTC, GIRO");
  assert.equal(basis({ ...live, f2: undefined }, time), "CCIR, GIRO");
  // The corrections have faded away, but the effective flux still applies.
  assert.equal(basis(live, time + 24 * hour), "CCIR, KC2G flux");
  assert.equal(basis({ flux: 120, effective: false }, time), "CCIR, NOAA flux");
  assert.equal(basis({ effective: false }, time), "CCIR, Assumed flux");
});

test("range rings get closer with zoom, and labels always sit on a ring", () => {
  const rim = 20015;
  assert.deepEqual(spacing(150 / rim), { step: 5000, labels: 5000 });
  assert.deepEqual(spacing(340 / rim), { step: 2500, labels: 5000 });
  assert.deepEqual(spacing(1144 / rim), { step: 1000, labels: 1000 });
  assert.deepEqual(spacing(3390 / rim), { step: 250, labels: 500 });
  for (let radius = 100; radius < 5000; radius += 10) {
    const { step, labels } = spacing(radius / rim);
    assert.equal(labels % step, 0);
  }
});
test("saved data is named with its age, and never passes for live", () => {
  const hour = 60 * minute;
  assert.equal(saved(time - 30 * minute, time, true), undefined);
  assert.equal(saved(undefined, time, true), "No recent data, typical conditions");
  assert.equal(saved(time - 2 * hour, time, true), "Old data 04:00 UTC");
  assert.equal(saved(time - 5 * minute, time, false), "Offline, data 05:55 UTC");
  assert.equal(saved(time - 30 * hour, time, false), "Offline, data 19 Dec 00:00 UTC");
  assert.equal(saved(time - 73 * hour, time, false), "Offline, typical conditions");
  assert.equal(saved(undefined, time, false), "Offline, typical conditions");
});
