import assert from "node:assert/strict";
import test from "node:test";
import { minute } from "../web/shared/time.ts";
import { kpAt, kpRows } from "../web/weather/kp.ts";
import { mergeKp, readings, warnings } from "../worker/kp.ts";

const planetary = (text: string, time: number) => kpAt(kpRows(text), time);
const at = (stamp: string) => Date.parse(`2026-12-${stamp}Z`);
const row = (stamp: string, kp: number, observed: string) => ({
  time_tag: `2026-12-${stamp}:00`,
  kp,
  observed,
});
// NOAA's own wording from the storm of 24 December 2026, newest first like the feed.
const alert = (issued: string, ...lines: string[]) => ({
  issue_datetime: `2026-12-${issued}:00.000`,
  message: ["Space Weather Message Code: WARK0X", ...lines, ""].join("\r\n"),
});
const storm = [
  alert(
    "24 17:47",
    "Serial Number: 675",
    "WARNING: Geomagnetic K-index of 6 expected ",
    "Valid From: 2026 Dec 24 1746 UTC",
    "Valid To: 2026 Dec 24 2359 UTC",
  ),
  alert(
    "24 08:07",
    "Serial Number: 2067",
    "ALERT: Geomagnetic K-index of 5 ",
    "Threshold Reached: 2026 Dec 24 0806 UTC",
  ),
  alert(
    "24 05:28",
    "Serial Number: 2280",
    "EXTENDED WARNING: Geomagnetic K-index of 5 expected",
    "Extension to Serial Number: 2280",
    "Valid From: 2026 Dec 23 1713 UTC",
    "Now Valid Until: 2026 Dec 24 2100 UTC",
  ),
  alert(
    "24 03:54",
    "Serial Number: 2280",
    "EXTENDED WARNING: Geomagnetic K-index of 5 expected",
    "Extension to Serial Number: 2279",
    "Valid From: 2026 Dec 23 1713 UTC",
    "Now Valid Until: 2026 Dec 24 2359 UTC",
  ),
  alert(
    "24 03:29",
    "Serial Number: 2279",
    "EXTENDED WARNING: Geomagnetic K-index of 5 expected",
    "Valid From: 2026 Dec 23 1713 UTC",
    "Now Valid Until: 2026 Dec 25 2359 UTC",
  ),
];
const forecast = [
  row("24T09:00", 4, "observed"),
  row("24T12:00", 4, "estimated"),
  row("24T15:00", 4, "estimated"),
  row("24T18:00", 4.67, "estimated"),
  row("24T21:00", 3.33, "estimated"),
  row("25T00:00", 2, "predicted"),
];

test("a storm warning raises the hours it covers and nothing else", () => {
  const rows = JSON.stringify(mergeKp(forecast, warnings(storm.slice(1)), [], at("24T12:35")));
  const kp = (stamp: string) => {
    const found = planetary(rows, at(stamp));
    return [found?.kp, found?.observed];
  };
  assert.deepEqual(kp("24T10:00"), [4, "observed"]);
  assert.deepEqual(kp("24T16:00"), [5, "warning"]);
  assert.deepEqual(kp("24T20:59"), [5, "warning"]);
  assert.deepEqual(kp("24T21:00"), [3.33, "predicted"]);
  assert.deepEqual(kp("25T01:00"), [2, "predicted"]);
});
test("later messages replace, extend or cancel a warning", () => {
  // 2279 ran until the 25th, but 2280 replaced it and was then corrected.
  assert.deepEqual(
    warnings(storm).map(({ level, to }) => [level, to]),
    [
      [5, at("24T21:00")],
      [6, at("24T23:59")],
    ],
  );
  const cancel = alert(
    "24 18:00",
    "Serial Number: 676",
    "CANCEL WARNING: Geomagnetic K-index of 6 expected ",
    "Cancel Serial Number: 675",
  );
  assert.deepEqual(
    warnings([cancel, ...storm]).map(({ level }) => level),
    [5],
  );
  const severe = alert(
    "24 18:00",
    "Serial Number: 131",
    "WARNING: Geomagnetic K-index of 7 or greater expected",
    "Valid From: 2026 Dec 24 1800 UTC",
    "Valid To: 2026 Dec 24 2359 UTC",
  );
  assert.equal(warnings([severe]).at(0)?.level, 7);
});
test("the live value is the higher of the last two half hours, across a 3 h boundary", () => {
  const hp = {
    datetime: ["24T17:00", "24T17:30", "24T18:00"].map((s) => `2026-12-${s}:00Z`),
    Hp30: [6, 6.333, 1],
  };
  const now = at("24T18:20");
  const rows = JSON.stringify(mergeKp(forecast, [], readings(hp), now));
  assert.deepEqual([planetary(rows, now)?.kp, planetary(rows, now)?.observed], [6.333, "Hp30"]);
  // Earlier half hours stand in until NOAA has measured the interval.
  assert.equal(planetary(rows, at("24T17:10"))?.kp, 6);
  // The forecast resumes 90 minutes after the newest reading began.
  assert.equal(planetary(rows, at("24T19:29"))?.observed, "Hp30");
  assert.equal(planetary(rows, at("24T19:30"))?.kp, 4.67);
});
test("half hours stand in for an interval that NOAA has not listed yet", () => {
  const table = forecast.filter(({ time_tag }) => !time_tag.startsWith("2026-12-24T15"));
  const hp = { datetime: ["2026-12-24T15:00:00Z", "2026-12-24T17:30:00Z"], Hp30: [5, 2] };
  const rows = JSON.stringify(mergeKp(table, [], readings(hp), at("24T18:20")));
  assert.equal(planetary(rows, at("24T15:10"))?.kp, 5);
});
test("missing, stale or malformed readings leave NOAA's values", () => {
  const now = at("24T18:20");
  const plain = mergeKp(forecast, [], [], now);
  assert.equal(plain.length, forecast.length);
  const old = { datetime: ["2026-12-24T14:00:00Z"], Hp30: [6] };
  assert.deepEqual(mergeKp(forecast, [], readings(old), now), plain);
  const odd = { datetime: ["2026-12-24T18:00:00Z"], Hp30: [-1] };
  assert.deepEqual(mergeKp(forecast, [], readings(odd), now), plain);
  assert.equal(planetary(JSON.stringify(plain), now + 10 * minute)?.observed, "predicted");
  // Hours already over keep NOAA's label.
  assert.equal(planetary(JSON.stringify(plain), at("24T13:00"))?.observed, "estimated");
});

test("an extreme Hp30 counts as Kp 9 instead of being dropped", () => {
  // GFZ's index has no upper end. It passed 11 in May 2024, and the map takes 0 to 9.
  const start = Date.UTC(2026, 11, 24, 12);
  const table = [{ time_tag: "2026-12-24T12:00:00", kp: 3, observed: "estimated" }];
  const hp = readings({
    datetime: ["2026-12-24T12:00:00Z", "2026-12-24T12:30:00Z"],
    Hp30: [11.33, 10.67],
  });
  const series = JSON.stringify(mergeKp(table, [], hp, start + 40 * 60000));
  for (const minutes of [10, 40]) {
    const row = planetary(series, start + minutes * 60000);
    assert.deepEqual([row?.kp, row?.observed], [9, "Hp30"]);
  }
  // The browser caps it too.
  assert.equal(kpRows(JSON.stringify([row("24T12:00", 11.33, "Hp30")]))[0].kp, 9);
});

test("a gap in Hp30 is not a quiet half hour", () => {
  const start = Date.UTC(2026, 11, 24, 12);
  const gap = JSON.parse('{"datetime":["2026-12-24T12:00:00Z"],"Hp30":[null]}');
  const rows = mergeKp([], [], readings(gap), start + 10 * minute);
  assert.equal(planetary(JSON.stringify(rows), start + 10 * minute), undefined);
});

test("hours that NOAA leaves out for a while keep the previous forecast", () => {
  // Around 00:00 UTC on 31 December 2026 the table had no row for the whole new day.
  const now = at("25T00:00");
  const day = [row("25T00:00", 2.33, "estimated"), row("25T03:00", 4.67, "estimated")];
  const later = row("26T00:00", 4.33, "predicted");
  const live = readings({ datetime: ["2026-12-24T21:00:00Z"], Hp30: [2] });
  const warned = [{ level: 5, from: at("25T03:00"), to: at("25T06:00") }];
  const before = mergeKp(
    [row("24T21:00", 4, "estimated"), ...day, row("26T00:00", 2, "predicted")],
    warned,
    live,
    at("24T23:45"),
  );
  const rows = mergeKp([row("24T18:00", 3.33, "observed"), later], warned, [], now, before);
  const text = JSON.stringify(rows);
  assert.deepEqual([planetary(text, at("25T01:00"))?.kp], [2.33]);
  assert.deepEqual(
    [planetary(text, at("25T04:00"))?.kp, planetary(text, at("25T04:00"))?.observed],
    [5, "warning"],
  );
  // NOAA's newer value wins, and a finished interval gets no old forecast or half hours.
  assert.equal(planetary(text, at("26T01:00"))?.kp, 4.33);
  assert.equal(planetary(text, at("24T21:10")), undefined);
  assert.equal(rows.length, 4);
});

test("warnings also cover the hours that NOAA leaves out", () => {
  const warned = (level: number) => [{ level, from: at("25T03:00"), to: at("25T06:00") }];
  const day = [row("25T00:00", 2, "estimated"), row("25T03:00", 2, "estimated")];
  const gap = [row("24T18:00", 3, "observed"), row("26T00:00", 2, "predicted")];
  type Storms = Parameters<typeof mergeKp>[1];
  const night = (...storms: Storms[]) => {
    let rows = mergeKp([...day, ...gap], storms[0], [], at("24T23:45"));
    storms.slice(1).forEach((storm, i) => {
      rows = mergeKp(gap, storm, [], at("25T00:00") + i * 15 * minute, rows);
    });
    const found = planetary(JSON.stringify(rows), at("25T04:00"));
    return [found?.kp, found?.observed];
  };
  // New, raised, lowered and cancelled. Then the feed fails, which cancels nothing.
  assert.deepEqual(night([], warned(6)), [6, "warning"]);
  assert.deepEqual(night(warned(5), warned(6)), [6, "warning"]);
  assert.deepEqual(night(warned(6), warned(5)), [5, "warning"]);
  assert.deepEqual(night(warned(6), []), [2, "predicted"]);
  assert.deepEqual(night(warned(6), undefined, undefined), [6, "warning"]);
  assert.deepEqual(night(warned(6), undefined, []), [2, "predicted"]);
  // The same while the table lists the hours, until NOAA has measured them.
  const listed = (kp: number, observed: string) => {
    const before = mergeKp([...day, ...gap], warned(6), [], at("24T23:45"));
    const table = [row("25T03:00", kp, observed)];
    const rows = mergeKp(table, undefined, [], at("25T05:00"), before);
    return planetary(JSON.stringify(rows), at("25T04:00"))?.kp;
  };
  assert.deepEqual([listed(3, "estimated"), listed(4, "observed")], [6, 4]);
});

test("the last half hours outlive a failed download until they expire", () => {
  const hp = { datetime: ["2026-12-24T17:30:00Z", "2026-12-24T18:00:00Z"], Hp30: [2, 3] };
  const before = mergeKp(forecast, [], readings(hp), at("24T18:20"));
  const live = (now: number, series = before) => {
    const rows = mergeKp(forecast, [], undefined, now, series);
    return { rows, kp: planetary(JSON.stringify(rows), now) };
  };
  const first = live(at("24T18:35"));
  assert.deepEqual([first.kp?.kp, first.kp?.observed], [3, "Hp30"]);
  // The next failure starts from what the first one stored.
  const second = live(at("24T19:20"), first.rows);
  assert.deepEqual([second.kp?.kp, second.kp?.observed], [3, "Hp30"]);
  assert.equal(live(at("24T19:35"), second.rows).kp?.observed, "predicted");
  // An answer without readings is no failure.
  const none = JSON.stringify(mergeKp(forecast, [], [], at("24T18:35"), before));
  assert.equal(planetary(none, at("24T18:35"))?.observed, "predicted");
});

test("older half hours stay through repeated failures", () => {
  // NOAA has not listed 21-24 yet.
  const table = [row("24T18:00", 3, "observed"), row("26T00:00", 2, "predicted")];
  const start = at("24T21:00");
  const hp = [2, 2, 3, 3, 4, 4].map((kp, i) => ({ time: start + i * 30 * minute, kp }));
  let kept = mergeKp(table, [], hp, at("25T00:00"));
  for (let now = at("25T00:15"); now <= at("25T03:00"); now += 15 * minute) {
    kept = mergeKp(table, [], undefined, now, kept);
    assert.deepEqual(kept, mergeKp(table, [], hp, now), new Date(now).toISOString());
  }
});

test("a measured interval counts before the half hour that reaches into it", () => {
  // The newest half hour covers 05:30 to 07:00, and NOAA has just measured 03 to 06.
  const rows = kpRows(
    JSON.stringify([
      { time_tag: "2026-12-20T05:30:00", kp: 7, observed: "Hp30", minutes: 90 },
      { time_tag: "2026-12-20T03:00:00", kp: 3, observed: "observed" },
      { time_tag: "2026-12-20T06:00:00", kp: 4, observed: "predicted" },
    ]),
  );
  const at = (hours: number, minutes: number) =>
    kpAt(rows, Date.UTC(2026, 11, 20, hours, minutes))?.kp;
  assert.deepEqual([at(5, 45), at(5, 59), at(6, 0), at(6, 59), at(7, 0)], [3, 3, 7, 7, 4]);
});
