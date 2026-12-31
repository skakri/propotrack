import { minute } from "./periods.ts";

// WSPR contacts between Maidenhead fields in the 20 minutes before the slot, for the whole world
// so that one cached answer serves everyone. At least three stations at each end keep single
// stations out, and callsigns never leave the database. https://wspr.live asks for fast queries
// limited by time and band.
const query = (end: number) => `SELECT band, a, b, uniqExact(sa, sb) AS n FROM (
SELECT band, substring(tx_loc, 1, 2) AS t, substring(rx_loc, 1, 2) AS r,
least(t, r) AS a, greatest(t, r) AS b,
if(t < r, tx_sign, rx_sign) AS sa, if(t < r, rx_sign, tx_sign) AS sb
FROM wspr.rx WHERE time >= toDateTime(${end - 1200},'UTC') AND time < toDateTime(${end},'UTC')
AND band IN (1, 3, 5, 7, 10, 14, 18, 21, 24, 28) AND t != r AND match(t, '^[A-R]{2}$') AND match(r, '^[A-R]{2}$'))
GROUP BY band, a, b HAVING uniqExact(sa) >= 3 AND uniqExact(sb) >= 3
ORDER BY band, a, b FORMAT CSV`;

export async function heard(request: Request, slot: number, ctx: ExecutionContext) {
  const age = Date.now() - slot;
  if (slot % (10 * minute) !== 0 || age < 6 * minute || age > 40 * minute)
    return new Response(null, { status: 404 });
  const cached = await caches.default.match(request);
  if (cached) return cached;
  const body = await fetch(
    `https://db1.wspr.live/?query=${encodeURIComponent(query(slot / 1000))}`,
    { signal: AbortSignal.timeout(8000) },
  )
    .then((response) => (response.ok ? response.text() : undefined))
    .catch(() => undefined);
  const valid = body !== undefined && /^(\d+,"[A-R]{2}","[A-R]{2}",\d+\n)*$/.test(body);
  const response = new Response(valid ? body : null, {
    status: valid ? 200 : 502,
    headers: {
      "Content-Type": "text/csv",
      "Cache-Control": `public, max-age=${valid ? 600 : 60}`,
    },
  });
  ctx.waitUntil(caches.default.put(request, response.clone()));
  return response;
}
