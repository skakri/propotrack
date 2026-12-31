// Solar flux at 10.7 cm, once a day: [time or start of the UTC day, flux].
type Day = [time: number, flux: number];

// NOAA's monthly forecast of the solar cycle: the smoothed flux by month, such as "2026-12". Leaves
// out rows that it cannot use. The Worker and the browser both read it.
export function solarMonths(rows: unknown) {
  const months = new Map<string, number>();
  if (!Array.isArray(rows)) return months;
  for (const row of rows) {
    const [month, flux] = [row?.["time-tag"], row?.["predicted_f10.7"]];
    if (typeof month === "string" && /^\d{4}-(0\d|1[0-2])$/.test(month) && typeof flux === "number")
      if (flux >= 60 && flux <= 400) months.set(month, flux);
  }
  return months;
}

type Forecast = { issued: number; rows: Day[] };
export type FluxDays = { measured?: Day[]; near?: Forecast; far?: Forecast };
type Reading = { time_tag: string; flux: number; reporting_schedule: string };

const sound = ([time, flux]: Day) => Number.isFinite(time) && flux >= 50 && flux <= 500;
const day = (date: string) => Date.parse(`${date} UTC`);

// Penticton measures three times a day. The one at local noon is the official value.
export function noon(readings: Reading[]): Day[] {
  const rows = readings
    .filter((row) => row.reporting_schedule === "Noon")
    .map((row): Day => [Date.parse(`${row.time_tag}Z`), row.flux])
    .filter(sound)
    .sort((a, b) => a[0] - b[0])
    .slice(-30);
  if (!rows.length) throw Error("Invalid flux");
  return rows;
}

function issue(name: string, text: string, rows: Day[]): Forecast {
  const [, date, hours, minutes] =
    /^:Issued: (\d{4} \w{3} \d\d) (\d\d)(\d\d) UTC/m.exec(text) ?? [];
  const issued = Date.parse(`${date} ${hours}:${minutes} UTC`);
  if (!issued || !rows.length || !rows.every(sound)) throw Error(`Invalid ${name}`);
  return { issued, rows };
}

// NOAA's 3-day prediction, issued every day.
export function daily(text: string) {
  const dates = /^:Prediction_dates:(.*)/m.exec(text)?.[1]?.match(/\d{4} \w{3} \d\d/g) ?? [];
  const values = /^:10cm_flux:\s+([\d ]+)/m.exec(text)?.[1]?.trim().split(/\s+/) ?? [];
  return issue(
    "3-day flux",
    text,
    dates.map((date, i) => [day(date), Number(values[i])]),
  );
}

// NOAA's 27-day outlook, issued every Monday.
export function monthly(text: string) {
  const rows = [...text.matchAll(/^(\d{4} \w{3} \d\d)\s+(\d+)\s+\d+\s+\d+\s*$/gm)];
  return issue(
    "27-day flux",
    text,
    rows.map(([, date = "", flux]) => [day(date), Number(flux)]),
  );
}
