import { inspection } from "../engine/chance.ts";
import type { Frame } from "../engine/messages.ts";
import { locator, rad } from "../shared/geo.ts";
import type { Offset } from "../shared/types.ts";

export type Path = {
  // What the engine found for it (see Engine.inspect()), and where it ends in map kilometres.
  info: NonNullable<Frame["info"]>;
  pick: Offset;
  mhz: number;
  // Only while sporadic E is shown.
  esMuf: number | undefined;
  // The chance of being heard, in words.
  chance: string[];
  // Contacts between the two fields now.
  proof: { name: string; pairs: (mhz: number) => string | undefined } | undefined;
};

// The lines about the selected path.
export function pathLines({ info, pick, mhz, esMuf, chance, proof }: Path) {
  const { lat, lon, support, muf, loss, hops } = inspection(info);
  const km = Math.hypot(...pick);
  const bearing = (Math.atan2(pick[0], pick[1]) / rad + 360) % 360;
  const lines = [
    `${locator({ lat, lon })}, ${km.toFixed(0)} km, ${bearing.toFixed(0)}°`,
    `Support ${support.toFixed(2)}, ${hops} hop${hops === 1 ? "" : "s"}`,
    `F2 MUF ${muf.toFixed(1)} MHz, ${loss.toFixed(1)} dB extra loss`,
  ];
  if (esMuf)
    lines.push(`Es MUF ≈ ${Math.round(esMuf)} MHz, ${mhz <= esMuf ? "possible" : "below dial"}`);
  lines.push(...chance);
  if (proof) lines.push(`WSPR now ${proof.name}: ${proof.pairs(mhz) ?? "too few reports"}`);
  return lines;
}
