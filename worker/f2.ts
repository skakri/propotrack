// Inputs that adjust the monthly F2 climatology towards current conditions.
export type Flux = [seconds: number, sfi: number][];

// KC2G fits an effective solar flux to ionosonde data every 15 minutes. Keep one value per hour.
export function fluxHistory(data: { "24h": { time: number; sfi: number }[] }): Flux {
  const rows = data["24h"];
  if (
    !rows?.length ||
    !rows.every(({ time, sfi }) => Number.isFinite(time) && sfi >= 40 && sfi <= 400)
  )
    throw Error("Invalid essn");
  return rows
    .filter((_, i) => (rows.length - 1 - i) % 4 === 0)
    .map(({ time, sfi }) => [time, Math.round(sfi * 10) / 10]);
}
