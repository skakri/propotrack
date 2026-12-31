import { chance, describe, type Path, type Station, scale } from "../engine/chance.ts";

const moment = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
export const monthName = (month: number) =>
  new Date(Date.UTC(2000, month - 1)).toLocaleDateString("en-US", {
    month: "short",
    timeZone: "UTC",
  });

function color(value: number) {
  if (value <= 0) return "#292f31";
  const t = Math.max(0, Math.min(1, (value - 0.28) / 0.58));
  return `rgb(${240 - 200 * t} ${157 + 47 * t} ${45 + 99 * t} / ${Math.sqrt(value)})`;
}
// "Under 5%" looks as closed as it is.
const chanceShade = (p = 0) => (p < 0.05 ? 0 : scale(p));

// One band at one moment. With a station the cell shows its chance of being heard.
type Result = {
  mhz: number;
  band: number;
  score: number;
  path: Path;
  station: Station | undefined;
};
function look({ mhz, score, path, station }: Result) {
  const support = `Support ${score.toFixed(2)}`;
  if (!station) return { shade: color(score), words: support };
  const p = chance(station, mhz, path);
  const heard = p === undefined ? "Too close to estimate" : `Heard ${describe(p)}`;
  return { shade: color(chanceShade(p)), words: `${heard}, ${support}` };
}

export function monthCell(result: Result, month: number, hour: number, flux?: number) {
  const { shade, words } = look(result);
  const when = `${monthName(month)} ${String(hour).padStart(2, "0")}:00 UTC`;
  const sfi = flux?.toFixed(0) ?? "120 assumed";
  return { shade, title: `${result.band}m, ${when}: ${words}, SFI ${sfi}` };
}

// `pairs` are real contacts on this path now.
type Weather = Partial<Record<"kp" | "flux" | "drap", number | undefined>> & {
  pairs?: string | undefined;
};
export function hourCell(result: Result, time: number, { kp, flux, drap, pairs }: Weather) {
  const { shade, words } = look(result);
  const parts = [
    words,
    pairs && `WSPR now ${pairs}`,
    `Kp ${kp ?? "unavailable"}`,
    `flux used ${flux ?? "120 assumed"}`,
    drap ? "D-RAP" : "No D-RAP",
  ].filter(Boolean);
  return { shade, title: `${result.band}m, ${moment.format(time)} UTC: ${parts.join(", ")}` };
}
