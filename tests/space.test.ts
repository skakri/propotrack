import assert from "node:assert/strict";
import test from "node:test";
import { fluxAt } from "../web/space/flux.ts";
import { aIndex, condition, halfHours, peak, scale, storms } from "../web/space/storms.ts";
import { summary } from "../web/space/summary.ts";
import { kpRows } from "../web/weather/kp.ts";
import { fluxOutlook } from "../web/weather/outlook.ts";
import { daily, monthly, noon } from "../worker/flux.ts";

const at = (day: number, hours = 0) => Date.UTC(2026, 11, day, hours);
const row = (time: number, kp: number, observed = "observed") => ({
  time_tag: new Date(time).toISOString().slice(0, 19),
  kp,
  observed,
});
// Planetary Kp of 23 to 29 December 2026 as NOAA measured it, with its daily A index.
const december: [number, number[]][] = [
  [16, [0.67, 0.67, 1.33, 1.67, 3.33, 4.67, 3.67, 4.33]],
  [44, [4.33, 5.67, 4.67, 4.0, 4.67, 5.33, 5.67, 3.67]],
  [14, [3.33, 2.67, 3.33, 2.33, 3.0, 2.67, 2.33, 3.0]],
  [5, [1.0, 1.0, 1.33, 1.0, 0.67, 1.33, 2.33, 1.67]],
  [5, [1.33, 1.33, 1.33, 1.33, 1.0, 1.0, 2.0, 1.67]],
  [7, [1.0, 1.33, 0.67, 1.33, 2.0, 2.67, 2.0, 2.33]],
  [16, [2.0, 3.67, 4.0, 1.67, 2.33, 3.0, 3.0, 4.0]],
];
const measured = december.flatMap(([, day], d) => day.map((kp, i) => row(at(23 + d, 3 * i), kp)));
const rows = kpRows(JSON.stringify(measured));
const flux = fluxOutlook(
  JSON.stringify({
    measured: [
      [at(26, 20), 92],
      [at(27, 20), 103],
      [at(28, 20), 105],
      [at(29, 20), 111],
    ],
    near: {
      issued: at(29, 22),
      rows: [
        [at(30), 110],
        [at(31), 115],
        [at(32), 120],
      ],
    },
    far: {
      issued: at(28, 7),
      rows: [
        [at(29), 110],
        [at(30), 90],
        [at(32), 90],
        [at(33), 118],
      ],
    },
  }),
);

test("the collector reads NOAA's flux products", () => {
  assert.deepEqual(
    noon([
      { time_tag: "2026-12-29T22:00:00", flux: 112, reporting_schedule: "Afternoon" },
      { time_tag: "2026-12-29T20:00:00", flux: 111, reporting_schedule: "Noon" },
      { time_tag: "2026-12-28T20:00:00", flux: 105, reporting_schedule: "Noon" },
      { time_tag: "2026-12-27T20:00:00", flux: -1, reporting_schedule: "Noon" },
    ]),
    [
      [at(28, 20), 105],
      [at(29, 20), 111],
    ],
  );
  const near = daily(
    ":Issued: 2026 Dec 29 2200 UTC\n:Prediction_dates:   2026 Dec 30   2026 Dec 31   2027 Jan 01\n" +
      ":10cm_flux:\n                        110           115           120\n#\n",
  );
  assert.deepEqual(near, {
    issued: at(29, 22),
    rows: [
      [at(30), 110],
      [at(31), 115],
      [at(32), 120],
    ],
  });
  assert.deepEqual(
    monthly(
      ":Issued: 2026 Dec 28 0739 UTC\n#  Date       10.7 cm      A Index    Kp Index\n" +
        "2026 Dec 28     105           5          2\n2027 Jan 01     120           8          3\n",
    ).rows,
    [
      [at(28), 105],
      [at(32), 120],
    ],
  );
  assert.throws(() => noon([]));
  assert.throws(() => daily("Service unavailable"));
  assert.throws(() => monthly("Service unavailable"));
});

test("a short forecast beats an older long one and starts after the measurements", () => {
  assert.deepEqual(
    flux.forecast.map(({ time, flux }) => [time, flux]),
    [
      [at(30), 110],
      [at(31), 115],
      [at(32), 120],
      [at(33), 118],
    ],
  );
});

test("the flux shown belongs to the selected time", () => {
  const now = at(30, 11);
  assert.deepEqual(fluxAt(flux, now, now), { time: at(29, 20), flux: 111, measured: true });
  assert.equal(fluxAt(flux, at(29, 12), now)?.flux, 105);
  assert.deepEqual(fluxAt(flux, at(31, 5), now), { time: at(31), flux: 115, measured: false });
  // A measurement of last week is not today's flux.
  assert.equal(fluxAt({ measured: flux.measured, forecast: [] }, at(36), at(36)), undefined);
  assert.equal(fluxAt(undefined, now, now), undefined);
});

test("NOAA's G levels start at a third below the whole number", () => {
  assert.deepEqual(
    [4.33, 4.67, 5.33, 5.67, 6.67, 7.67, 8.67, 9].map(scale),
    [0, 1, 1, 2, 3, 4, 4, 5],
  );
});

test("Hp30 never gets a storm class", () => {
  const word = (kp: number, observed: string) =>
    condition(kpRows(JSON.stringify([row(at(30), kp, observed)]))[0]);
  assert.equal(word(5, "Hp30"), "High");
  assert.equal(word(5, "observed"), "G1 storm");
  assert.deepEqual(
    [2.33, 2.67, 3.67].map((kp) => word(kp, "Hp30")),
    ["Quiet", "Unsettled", "Active"],
  );
});

test("the A index of a day matches NOAA's", () => {
  for (const [i, [a]] of december.entries()) assert.equal(aIndex(rows, at(24 + i)), a);
  assert.equal(aIndex(rows.slice(0, 5), at(24)), undefined);
});

test("storms and peaks use measured Kp only, up to the selected time", () => {
  assert.deepEqual(storms(rows, at(30)), [
    { from: at(23, 15), to: at(23, 18), level: 1 },
    { from: at(24, 3), to: at(24, 21), level: 2 },
  ]);
  assert.equal(storms(rows, at(24, 3)).length, 1);
  assert.equal(peak(rows, at(25), 24), 5.67);
  assert.equal(peak(rows, at(30), 72), 4);
  // Half a day of data cannot tell the peak of three.
  assert.equal(peak(rows.slice(-4), at(30), 72), undefined);
  assert.equal(peak([], at(30), 24), undefined);
});

const say = (time: number, now: number, series: object[], more = {}) =>
  summary({ time, now, kp: kpRows(JSON.stringify(series)), ...more });

test("the summary names what matters", () => {
  const now = at(30, 1);
  const quiet = [row(at(30), 1, "Hp30")];
  assert.deepEqual(say(now, now, quiet), ["Geomagnetic activity is quiet."]);
  assert.deepEqual(say(now, now, [row(at(30), 4, "Hp30")]), [
    "Elevated geomagnetic activity may degrade polar paths.",
  ]);
  assert.deepEqual(say(now, now, [row(at(30), 5, "Hp30")]), [
    "Geomagnetic activity is high and may disturb paths, most of all near the poles.",
  ]);
  assert.deepEqual(say(now, now, quiet, { absorption: "Flare absorption" }), [
    "Solar flare absorption weakens daylight paths, the lower bands most.",
    "Geomagnetic activity is quiet.",
  ]);
  assert.deepEqual(say(now, now, [...quiet, row(at(30, 12), 5, "predicted")]), [
    "Geomagnetic activity is quiet.",
    "NOAA expects a G1 storm from 30 Dec 12:00 UTC.",
  ]);
  assert.equal(
    say(now, now, quiet, { flux })[1],
    "Solar flux has risen from 92 to 111 since 26 Dec.",
  );
});

test("missing data are never called quiet", () => {
  const now = at(30, 1);
  assert.deepEqual(kpRows(JSON.stringify([{ ...row(at(30), 1), kp: null }])), []);
  assert.deepEqual(say(now, now, []), ["No current geomagnetic data."]);
  assert.deepEqual(summary({ time: now, now }), ["No current geomagnetic data."]);
});

test("a recent storm stays in the summary after Kp has dropped", () => {
  const later = at(26, 12);
  assert.deepEqual(summary({ time: later, now: later, kp: rows }), [
    "Geomagnetic activity is quiet, but the G2 storm measured until 24 Dec 21:00 UTC may still affect some paths.",
  ]);
  const week = at(29, 1);
  assert.deepEqual(summary({ time: week, now: week, kp: rows }), [
    "Geomagnetic activity is quiet.",
  ]);
});

test("a past moment knows nothing of what came after it", () => {
  const now = at(30, 1);
  const past = at(23, 1);
  assert.deepEqual(summary({ time: past, now, kp: rows, flux }), [
    "Geomagnetic activity is quiet.",
  ]);
  assert.ok(
    !summary({ time: at(29, 1), now, kp: rows, flux })
      .join()
      .includes("111"),
  );
});

const now = at(30, 13);
const hp = (kp: number) => ({ ...row(at(30, 13), kp, "Hp30"), minutes: 90 });
const quiet = "Geomagnetic activity is quiet.";

test("a storm warning in force shows while Hp30 is still low", () => {
  assert.deepEqual(say(now, now, [hp(1), row(at(30, 12), 5, "warning")]), [
    quiet,
    "A NOAA G1 storm warning is in force.",
  ]);
  assert.deepEqual(say(now, now, [hp(1), row(at(30, 12), 5, "predicted")]), [
    quiet,
    "NOAA expects a G1 storm before 30 Dec 15:00 UTC.",
  ]);
});

test("the strongest storm ahead is named, also during a storm", () => {
  const ahead = [row(at(30, 15), 5, "predicted"), row(at(30, 18), 8, "predicted")];
  assert.deepEqual(say(now, now, [hp(1), ...ahead]), [
    quiet,
    "NOAA expects storms up to G4 from 30 Dec 15:00 UTC.",
  ]);
  assert.equal(
    say(now, now, [hp(5), ahead[1]])[1],
    "NOAA expects a G4 storm from 30 Dec 18:00 UTC.",
  );
  assert.equal(say(at(30, 16), now, ahead)[1], "NOAA expects a G4 storm from 30 Dec 18:00 UTC.");
  // Nothing about a storm that is no worse than the present one.
  assert.equal(say(at(30, 19), now, ahead).length, 1);
  // Absorption and an earlier storm leave room for it.
  const past = row(at(30, 6), 6);
  const full = say(now, now, [hp(4), past, ahead[1]], { absorption: "Flare + proton" });
  assert.ok(full.length <= 3 && full.join().includes("G4"));
});

test("G4 and G5 reach beyond the poles", () => {
  assert.deepEqual(say(now, now, [row(at(30, 12), 9)]), [
    "A G5 storm may disrupt HF paths in many areas, not only near the poles.",
  ]);
});

test("the strongest recent storm counts, and G1 only for a day", () => {
  const g4 = row(at(28, 12), 8);
  const g1 = row(at(29, 21), 5);
  assert.match(say(now, now, [hp(1), g4, g1])[0], /the G4 storm measured until 28 Dec 15:00 UTC/);
  assert.match(say(now, now, [hp(3), g1])[0], /unsettled, and the G1 storm/);
  assert.deepEqual(say(now, now, [hp(1), row(at(28, 12), 5)]), [quiet]);
});

test("each time gets its own tense", () => {
  assert.deepEqual(say(at(30, 14), now, [hp(1)]), [
    "Geomagnetic activity is expected to be quiet.",
  ]);
  assert.deepEqual(say(at(33), now, []), ["No geomagnetic forecast for this time."]);
  // NOAA has not listed the interval yet, and its forecast is no measurement.
  assert.deepEqual(say(at(30, 10), now, [row(at(30, 9), 5, "estimated")]), [
    "No measured geomagnetic data for this time.",
  ]);
});

test("Hp30 has no upper end", () => {
  assert.match(say(now, now, [hp(10.33), row(at(30, 12), 3, "predicted")])[0], /activity is high/);
});

test("a strong flare is told apart", () => {
  assert.equal(
    say(now + 12 * 3600000, now, [hp(1)], { absorption: "Proton absorption, held" })[0],
    "The proton event may still absorb signals near the poles.",
  );
  assert.equal(
    say(now, now, [hp(1)], { absorption: "Strong flare" })[0],
    "A strong solar flare may black out daylight paths.",
  );
});

test("the flux trend does not compare a new forecast with an old one", () => {
  const steady = fluxOutlook(
    JSON.stringify({
      measured: [[at(29, 20), 140]],
      near: {
        issued: at(29, 22),
        rows: [
          [at(30), 140],
          [at(31), 140],
          [at(32), 142],
        ],
      },
      far: { issued: at(28, 7), rows: [[at(33), 118]] },
    }),
  );
  assert.deepEqual(say(now, now, [hp(1)], { flux: steady }), [quiet]);
  assert.deepEqual(say(at(31, 13), now, [row(at(31, 12), 1, "predicted")], { flux: steady }), [
    "Geomagnetic activity is expected to be quiet.",
  ]);
});

test("the 27-day outlook of a Monday does not hide or fake a trend", () => {
  const outlook = (near: number, far: number) =>
    fluxOutlook(
      JSON.stringify({
        measured: [[at(29, 20), 100]],
        near: {
          issued: at(29, 22),
          rows: [
            [at(30), near],
            [at(31), near],
          ],
        },
        far: { issued: at(30, 7), rows: [30, 31, 32, 33].map((day) => [at(day), far]) },
      }),
    );
  // The measured value may be compared with any forecast.
  assert.match(say(now, now, [hp(1)], { flux: outlook(115, 115) }).join(), /from 100 to 115/);
  // A value from one forecast may not be compared with the other.
  const later = say(at(31, 13), now, [row(at(31, 12), 1, "predicted")], {
    flux: outlook(100, 115),
  });
  assert.doesNotMatch(later.join(), /Solar flux/);
});

test("Hp30 stands in for a finished interval that NOAA has not listed yet", () => {
  // 30 December 2026 at 15:09 UTC.
  const half = (time: string, kp: number, minutes = 30) => ({
    time_tag: `2026-12-30T${time}:00`,
    kp,
    observed: "Hp30",
    minutes,
  });
  const live = kpRows(
    JSON.stringify([
      half("14:30", 3, 90),
      half("14:00", 3),
      half("13:30", 2.667),
      half("13:00", 3.333),
      half("12:30", 3),
      half("12:00", 4),
      row(at(30, 9), 4),
    ]),
  );
  assert.ok(Math.abs((halfHours(live, at(30, 12)) ?? 0) - 3.17) < 0.01);
  // One or two half hours say too little about three hours.
  assert.equal(halfHours(live.slice(0, 2), at(30, 12)), undefined);
  assert.equal(halfHours(live, at(30, 15)), undefined);
});
