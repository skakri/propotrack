# Weather data

What the server collects, how the browser uses it, and the limits that shape both.

## Collection

Run a [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) every five minutes. Fetch each due product once for all users. Store the source payload with its collection time and source validity metadata where available. Validate the response before replacing a good value. The collector checks only the size and a marker of large files and leaves parsing the D-RAP and aurora grids to the browser. GloTEC is reduced on the server. Measure scheduled CPU on Cloudflare, especially for OVATION.

| Input                                                                                                    | Collection | KV keys               | Writes/day |
| -------------------------------------------------------------------------------------------------------- | ---------- | --------------------- | ---------: |
| [D-RAP](https://services.swpc.noaa.gov/text/drap_global_frequencies.txt)                                 | 5 min      | UTC slot and latest   |        576 |
| [OVATION](https://services.swpc.noaa.gov/json/ovation_aurora_latest.json)                                | 10 min     | UTC slot              |        144 |
| [Kp including predictions](https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json) | 15 min     | latest rolling series |         96 |
| [Smoothed F10.7](https://services.swpc.noaa.gov/json/solar-cycle/predicted-solar-cycle.json)             | daily      | latest monthly series |          1 |
| [F10.7](https://services.swpc.noaa.gov/json/f107_cm_flux.json), measured and predicted                   | 3 h        | latest series         |          8 |
| [Ionosphere snapshot](https://prop.kc2g.com/stations/)                                                   | 10 min     | UTC slot              |        144 |

The collector targets **969 writes/day**, leaving 31 for retries or other usage. Request the most recent completed ten-minute slot when aurora is enabled. Expire slot keys after 30 hours. At sampled payload sizes of 42 KB and 918 KB, the two archives occupy about 181 MB combined. Retain the latest solar series across outages and flag stale data.

## Kp

`kp` keeps the layout of NOAA's table, with changes made by `worker/kp.ts`. NOAA marks the whole current UTC day "estimated", including hours still ahead, and those values are its forecast. The collector labels unfinished intervals "predicted" and raises them to the level of any active [NOAA storm warning](https://services.swpc.noaa.gov/products/alerts.json). On 24 December 2026 the forecast gave Kp 2.3 to 3 for an afternoon that reached 4.7 to 5.7, while a Kp 5 warning was in force.

The live value is [Hp30](https://kp.gfz.de/en/) from GFZ Potsdam, a half-hourly planetary index on a scale like Kp. The newest half hour may be unfinished, so the higher of the last two counts, for 90 minutes from the start of the newest. Earlier half hours stand in until NOAA has measured the interval. Hp30 can peak above Kp and has no upper end, so it is capped at 9. If GFZ fails, the last half hours stay until they expire. If the warnings fail, the rest of the series is stored without them.

## Space weather panel

The panel (`web/weather/space.ts`, `web/ui/spacePanel.ts`) explains conditions and does not change the model. SFI is the F10.7 that Penticton measured at its last local noon, or NOAA's forecast for a later day. The map keeps using the effective flux, which Details shows as "Used by the map".

`flux` combines NOAA's [measurements](https://services.swpc.noaa.gov/json/f107_cm_flux.json), [3-day prediction](https://services.swpc.noaa.gov/text/3-day-solar-geomag-predictions.txt) and [27-day outlook](https://services.swpc.noaa.gov/text/27-day-outlook.txt). The short prediction replaces the days it shares with the long one. A source that fails keeps its last values, which carry their own dates.

Kp history, storms, the A index and the Kp forecast come from `kp`, which holds a week of NOAA's three-hour values. Storm levels G1–G5 use measured Kp or NOAA's forecast of it. Hp30 at storm level is called "High". The A index is the mean of the last eight ap values and equals NOAA's daily estimate at midnight. The highest Kp needs all but two of its intervals.

The summary is a fixed set of sentences, at most three: flare or proton absorption, geomagnetic activity, a storm, and a flux change of 10% or more. A storm that NOAA expects within a day comes before one that has passed, and is mentioned if it is worse than the present. A past storm is mentioned for three days, or one day for G1. These limits are no estimate of recovery. The flux trend looks two days ahead within one forecast issue, or three days back. For a past moment the panel uses only what was measured by then.

## Heard now

`/api/heard/<slot>` lists pairs of Maidenhead fields with WSPR contacts in the 20 minutes before the slot, from [wspr.live](https://wspr.live/). One fixed query covers the whole world, takes a fraction of a second and returns about 7 KB. The edge keeps the answer for ten minutes, so visitors never reach wspr.live directly, and nothing is written to KV. A failure is remembered for one minute. Only pairs with at least three stations at each end are returned, without callsigns. The browser picks the links to its own field, which it never sends. A selected path uses the same answer: the readout names the pairs between its two fields on the tuned band, and a dot marks every band with contacts in the Now column of the chart. Below that the page says "Too few reports", which does not mean a closed band. A visitor costs one Worker request per ten minutes while the layer is on or a path is selected. wspr.live allows free, non-commercial projects.

## Ionosphere snapshot

Each `ion/<slot>` value is a compact product for the browser. It never contains upstream records. A second Cron Trigger collects it one minute after the other feeds, because receiving and parsing GloTEC uses much of the CPU limit for one invocation. Its sources fail independently. When flux or GloTEC fails, the collector copies the value from the newest snapshot of the last six hours. GloTEC counts until six hours after its valid time. Any other missing field means the browser does without it.

`flux` holds a week of hourly [effective solar flux](https://prop.kc2g.com/api/essn.json) that KC2G fits to ionosonde measurements. It is computed from their sunspot number, because their own flux uses a different curve from the model. It replaces the monthly F10.7 prediction because the CCIR maps respond to the state of the ionosphere and a monthly prediction can miss it by a wide margin. The last value holds for three days. Outside that range the model uses the monthly prediction, then 120.

`f2` holds foF2 and data coverage from [NOAA GloTEC](https://www.swpc.noaa.gov/products/glotec), resampled from a 2.5 MB file to the 5° model nodes. It arrives about 30 minutes after its valid time. Rust turns it into a ratio against CCIR at that time and applies the ratio at the requested time, so the daily cycle still comes from CCIR. The ratio is weighted by coverage, because GloTEC falls back on its own background model where it has no data. Some files have a few empty cells, which count as no coverage. A file with more than 5% empty cells is rejected. It fades with a six-hour time constant in forecasts.

GloTEC earns its share of the CPU limit. A test used WSPR reports from four hours a day between 22 November and 21 December 2026. It took paths heard on one day but not on another at the same hour and asked whether the model gave more support on the right day. Guessing scores 50%. GloTEC scored 54.6%, effective flux alone 51.8% (difference 2.9 points, 95% range 2.2 to 3.6). This says nothing about other seasons yet.

`regions` holds foF2 and M(3000)F2 from fresh GIRO ionosondes, averaged in two-degree bins and rounded to 0.1 MHz and 0.05. Rust compares them with the GloTEC-adjusted model and spreads each remaining error over about 1,500 km. The model counts as one observation in that average, so a single ionosonde moves its own location halfway. The same six-hour fade applies.

Kp still lowers support during storms. Measurements already include some of that storm effect, so support may be too low near measured regions when Kp exceeds 4.

## Sporadic E

The optional Es layer uses [GIRO](https://giro.uml.edu/didbase/RulesOfTheRoad.html) observations via KC2G. Restrict collection to GIRO records with positive foEs, nonzero confidence codes (including the -1 sentinel), and ages of 0–20 minutes. Average foEs in two-degree bins and store them as `cells` in the ionosphere snapshot. Convert to a reference single-hop MUF at 2,000 km with a spherical 110 km shell and round to 2 MHz bands. Store only this derived product in KV. The displayed UTC stamp identifies the collection slot. Allow up to 20 minutes of snapshot fallback, so the oldest input could be 40 minutes old.

For a selected path, Rust finds the nearest sampled bin centre within 200 km of its great-circle midpoint. It rescales reference MUF by the ratio of secants of incidence at the shell, rejecting paths beyond the geometric horizon. Height, bin size, age and proximity cutoffs are modelling assumptions. Circles indicate sampled regions, with a minimum marker size for visibility. A white dot marks a centre usable as a single-hop midpoint. Tap it to select a destination at twice the distance along the same bearing, or use the Es path button to cycle through these destinations. The selected frequency can still exceed the estimated MUF. Sparse or missing data cannot establish that a band is closed. Es is independent of the F2 model and has no forecast. DIAS is used for manual spot checks only.

Expose read-only same-origin endpoints for the three series (`kp`, `solar` and `flux`) and individual grid snapshots. Restrict requests to known products and recent UTC slots. Cache shared responses at the edge, tolerate [KV propagation delay](https://developers.cloudflare.com/kv/concepts/how-kv-works/), and fall back to a preceding valid slot. The browser asks for a slot only once it is three minutes old, and a missing one is an empty 204 answer. Fetch historical grids on demand after scrubbing settles. Avoid downloading an entire day of aurora on startup.
