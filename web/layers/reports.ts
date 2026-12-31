import { el, input, text } from "../shared/dom.ts";
import { minute, utc } from "../shared/time.ts";
import type { State } from "../state.ts";
import { amount, contacts, heardSlot, type Link } from "../weather/heard.ts";

// Downloads the reports while someone needs them, and passes on the fields with contacts. They say
// nothing about any other moment.
export function reports(current: () => State, show: (fields: Link[]) => void) {
  let latest: { slot: number; links: ReturnType<typeof contacts> } | undefined;
  let asking = false;
  let retry = 0;
  window.addEventListener("online", () => {
    retry = 0;
  });
  const recent = (minutes: number) =>
    latest && Date.now() - latest.slot <= minutes * minute ? latest : undefined;
  function update() {
    const on = input("heard").checked;
    const { live, waiting, mhz, grid } = current();
    const found = recent(60);
    const fields = on && live && found && !waiting ? [...found.links(mhz, grid)] : [];
    fields.sort((a, b) => b.count - a.count);
    const count = fields.length
      ? `${fields.length} field${fields.length === 1 ? "" : "s"}`
      : "Too few reports";
    text(
      "heardStatus",
      !on
        ? ""
        : !live
          ? "Only at Now"
          : found
            ? `${count}, ${utc(found.slot - 20 * minute)}–${utc(found.slot)} UTC`
            : asking
              ? "Loading…"
              : "Unavailable",
    );
    el("heardStatus").title = fields.map((f) => `${f.field} ${amount(f.count)}`).join(", ");
    show(fields);
  }
  async function refresh() {
    const slot = heardSlot(Date.now());
    const { live, pick } = current();
    const wanted = (input("heard").checked || pick) && live;
    if (!wanted || document.hidden || asking || latest?.slot === slot || Date.now() < retry)
      return update();
    asking = true;
    update();
    try {
      const response = await fetch(`/api/heard/${slot}`, { signal: AbortSignal.timeout(15000) });
      if (response.ok && response.headers.get("Content-Type")?.startsWith("text/csv"))
        latest = { slot, links: contacts(await response.text()) };
    } catch {
      // Keep the last reports until they are an hour old.
    }
    if (latest?.slot !== slot) retry = Date.now() + minute;
    asking = false;
    update();
  }
  // What WSPR stations achieved between the two fields of the selected path, on every band.
  function between() {
    const { pinned, grid, to } = current();
    // The page calls these contacts current. Normally the newest are at most 21 minutes old.
    const found = recent(30);
    const [here, there] = [grid.slice(0, 2), to?.slice(0, 2)];
    if (pinned || !found || !there || there === here) return;
    const pairs = (mhz: number) => {
      const link = found.links(mhz, grid).find(({ field }) => field === there);
      return link && `${amount(link.count)} pairs`;
    };
    return { name: `${here}–${there}`, pairs };
  }
  return { update, refresh, between };
}
