import { minute } from "./periods.ts";
// Rows cover three hours unless `minutes` says otherwise. The browser prefers
// measured rows and then takes the first that fits. Under a warning, `forecast` keeps NOAA's own value.
export type Kp = {
  time_tag: string;
  kp: number;
  observed: string;
  minutes?: number;
  forecast?: number;
};
export type Alert = { issue_datetime: string; message: string };
export type Hp30 = { datetime: string[]; Hp30: number[] };
export type Warning = { level: number; from: number; to: number };
export type Reading = { time: number; kp: number };

const utc = (stamp: string) => Date.parse(`${stamp.replace(/Z$/, "")}Z`);

// NOAA storm warnings in force. A later message can extend, correct, shorten or cancel one.
export function warnings(alerts: Alert[]): Warning[] {
  const active = new Map<string, Warning>();
  for (const { message } of [...alerts].reverse()) {
    const level = /WARNING: Geomagnetic K-index of (\d)/.exec(message)?.[1];
    if (!level) continue;
    const serial = (label: string) =>
      `${level}/${new RegExp(`^${label}: (\\d+)`, "m").exec(message)?.[1]}`;
    const date = (label: string) => {
      const [, day, hours, minutes] =
        new RegExp(`^${label}: (\\d{4} \\w{3} \\d\\d) (\\d\\d)(\\d\\d) UTC`, "m").exec(message) ??
        [];
      return Date.parse(`${day} ${hours}:${minutes} UTC`);
    };
    active.delete(serial("Extension to Serial Number"));
    active.delete(serial("Cancel Serial Number"));
    const from = date("Valid From");
    const to = date("(?:Valid To|Now Valid Until)");
    if (from < to) active.set(serial("Serial Number"), { level: Number(level), from, to });
  }
  return [...active.values()];
}

export const readings = ({ datetime, Hp30 }: Hp30): Reading[] =>
  datetime.map((stamp, i) => ({ time: utc(stamp), kp: Hp30[i] ?? Number.NaN }));

// NOAA's table holds measured values for finished intervals and its forecast for the rest of the
// day, all marked "estimated". Put GFZ's half-hourly Hp30 in front where NOAA has not measured,
// and raise the hours ahead to any storm warning. For some minutes around midnight UTC the table
// has no row for the new day, so hours ahead that it leaves out keep their previous forecast. If GFZ
// failed, `hp` is missing and the previous half hours count until they expire. If the alerts failed,
// `storms` is missing and the previous warnings stay. An empty list means that none is in force.
export function mergeKp(
  table: Kp[],
  storms: Warning[] | undefined,
  hp: Reading[] | undefined,
  now: number,
  previous: Kp[] = [],
): Kp[] {
  const listed = new Set(table.map(({ time_tag }) => time_tag));
  const kept = previous
    .filter(
      ({ time_tag, observed }) =>
        observed !== "Hp30" && !listed.has(time_tag) && utc(time_tag) + 180 * minute > now,
    )
    .map(({ forecast, ...row }) => ({ ...row, kp: forecast ?? row.kp }));
  const warned = new Map(
    previous
      .filter(({ observed }) => observed === "warning")
      .map(({ time_tag, kp }) => [time_tag, kp]),
  );
  const rows = [...table, ...kept].map((row) => {
    const start = utc(row.time_tag);
    const end = start + 180 * minute;
    if (row.observed === "observed" || end <= now) return row;
    // ponytail: a warning for part of an interval raises all of it. Split rows if that misleads.
    const level = storms
      ? Math.max(
          ...storms.filter(({ from, to }) => from < end && to > start).map((storm) => storm.level),
          0,
        )
      : (warned.get(row.time_tag) ?? 0);
    return level > row.kp
      ? { ...row, kp: level, observed: "warning", forecast: row.kp }
      : { ...row, observed: "predicted" };
  });
  const measured = (time: number) =>
    table.some(({ time_tag, observed }) => {
      const age = time - utc(time_tag);
      return observed === "observed" && age >= 0 && age < 180 * minute;
    });
  const live = (
    hp ??
    previous
      .filter(({ observed }) => observed === "Hp30")
      .map(({ time_tag, kp }) => ({ time: utc(time_tag), kp }))
      .reverse()
  )
    // NOAA lists a finished interval a little late, so its first half hour is over three hours old.
    .filter(
      ({ time, kp }) => time <= now && now - time < 240 * minute && Number.isFinite(kp) && kp >= 0,
    )
    // Unlike Kp, Hp30 has no upper end. The model and the browser take 0 to 9.
    .map(({ time, kp }) => ({ time, kp: Math.min(9, kp) }))
    .reverse()
    .flatMap(({ time, kp }, i, all): Kp[] => {
      const time_tag = new Date(time).toISOString().slice(0, 19);
      // The newest half hour may still be in progress, and the next is up to an hour away.
      if (i || now - time >= 90 * minute)
        return measured(time) ? [] : [{ time_tag, kp, observed: "Hp30", minutes: 30 }];
      const before = all[1]?.time === time - 30 * minute ? all[1].kp : 0;
      return [{ time_tag, kp: Math.max(kp, before), observed: "Hp30", minutes: 90 }];
    });
  return [...live, ...rows];
}
