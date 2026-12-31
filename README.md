<p align="center"><img src="docs/logo.svg" width="128" height="128" alt="Propotrack logo"></p>
<h1 align="center">Propotrack</h1>
<p align="center">
  HF propagation map in the browser · <a href="https://propo.yl3ask.radio">Open the map</a>
</p>
<p align="center">
  <b>Propotrack</b> ·
  <a href="https://github.com/skakri/FT8YL">FT8YL</a> ·
  <a href="https://github.com/skakri/digibrig">Digibrig</a>
</p>

[Propotrack](https://propo.yl3ask.radio) is a browser-based HF propagation map. The map estimates the chance of being heard from a station at a selected frequency and UTC time. A switch shows the modelled support of the short path instead, without distance, power or noise. Neither can predict a particular contact.

![Chance of being heard on 40 m from Riga with 100 W of FT8 and the aurora on, above the 48-hour chart for a path to south-west Germany, with dots on the bands where WSPR stations are heard now](docs/screenshot.png)

## Development

Use Node 22.20 or newer, stable Rust with rustfmt and Clippy, and the matching wasm-bindgen CLI.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.121 --locked
npm ci
npm run check
npm run preview
```

Open [the local Worker](http://localhost:8787). To populate local KV, trigger the collector in another terminal. Wrangler emulates the scheduled handler locally. NOAA and KC2G downloads are real.

```sh
curl -fsS 'http://localhost:8787/__scheduled?cron=*/5+*+*+*+*'
curl -fsS 'http://localhost:8787/__scheduled?cron=1-56/5+*+*+*+*'
```

Reload the map after collection. For frontend development alone, `npm run dev` starts Vite with the fallback ionosphere. No Cloudflare credentials are needed for either local workflow.

- `npm run format` runs rustfmt and Biome with safe fixes.
- `npm run check` enforces formatting, Clippy and Biome with warnings treated as errors, runs native tests, builds Wasm, checks the TypeScript of the site, the Worker and the tests in strict mode, bundles the site and runs the Node tests.
- `npx playwright install chromium` then `npm run smoke` exercises the production bundle. Set `MAP_URL=http://localhost:8787` to include local KV. Set `CHROME_CHANNEL=chrome` to use installed Chrome.
- GitHub Actions runs checks, browser tests and a Wrangler deployment dry run for pushes and pull requests.

## Opening the map

Open at **Now** and the last selected frequency. Centre on a saved station or request browser location on first use. The browser caches only the last six-character GPS grid for automatic startup. When no saved or linked station takes priority, the map opens at the centre of that grid while GPS updates. A fix in the same grid keeps that centre and preserves the view. If GPS fails, the last grid stays visible or the map opens in Riga demo mode when no grid is cached. Select the station button to enter a place, Maidenhead locator or coordinates. Keep coordinates in the browser. Only remember a station when the user chooses to save it.

On a phone held sideways the map stays in place on the left and everything else scrolls beside it.

Use an azimuthal equidistant view with distance rings, bearings, coastlines and day/night shading. Show the selected frequency in MHz with band presets, a slider and precise numeric entry. A second slider spans −24 h to +24 h with a **Now** button, explicit UTC date and time, and source freshness. Click the map or press the crosshair in the header and type a place, grid or coordinates to select one. Selecting a destination shows bearing, range, limiting MUF, loss and hop count for the selected mode.

The browser remembers short-path support, day and night, aurora, Sporadic E and range ring settings across visits. Shared links keep the viewer’s layer preferences.

### Finding a place

Both fields accept a place name, such as `kekava` or `springfield, us`, and offer matches with their grids. The list has about 43,000 places from [GeoNames](https://www.geonames.org/): those over 10,000 people, capitals and regional seats, with English names and local names in Latin letters. It is downloaded when a field first gets the focus and searched in the browser, so nothing typed leaves the device. The service worker does not save it, so place search works offline only while the browser still has its copy. Grids and coordinates always work.

To renew `data/places.txt`, unpack `cities5000.zip` and `alternateNamesV2.zip` from the [GeoNames export](https://download.geonames.org/export/dump/) into a folder with `admin1CodesASCII.txt` and `countryInfo.txt`, then run `node --experimental-strip-types tools/places.mjs <folder>`.

### Sharing a view

Use **Share** in the header to copy a link. Leave **Follow current time** on for a current map or turn it off and choose a UTC date and time. A fixed link centres the timeline and chart on that instant. **Now** restores the rolling timeline. Outside the archive, the map still runs the model and labels missing inputs. The link captures settings, so later weather revisions can change the result.

- [KO26 on the 40 m preset](https://propo.yl3ask.radio/#grid=KO26&band=40m)
- [KO26 to FN31PR at 7.123 MHz on 20 December 2026 at 08:30 UTC](https://propo.yl3ask.radio/#grid=KO26&to=FN31PR&freq=7.123&time=2026-12-20T08:30:00Z)

Generated links use the URL fragment so station data stays out of HTTP requests. The same fields can be supplied as query parameters, which are visible to the server. Both grids use four or six Maidenhead characters. A selected point reopens at its grid centre. Exact GPS coordinates are excluded. Explicit `freq` in MHz takes priority over `band`. Use ISO 8601 `time` or separate `date=2026-12-20&time=08:30` fields. Missing time zones default to UTC. Opening a link leaves remembered station and frequency preferences intact.

**Share → Image** makes a PNG of the map as it is on the screen, with the grid, frequency, time, path details, legend and logo. It can be copied or saved, and is drawn in the browser (`web/ui/card.ts`).

### Reading a path

Click or tap a destination to compare ten band presets over 49 hourly samples centred on the current time. Amber through green indicates increasing model support. Hover or focus a cell for its UTC date, score and inputs. Select it to tune the map to that band and time. On mobile, scroll the chart horizontally. Arrow keys move between cells and Enter selects one.

A separate Wasm worker shares the solar and Kp series across all hours. `/api/drap-day/<slot>` and `/api/ion-day/<slot>` each return all 24 past columns, which saves Worker requests. One request for both would exceed the CPU limit of the Free plan. An archive missing from the edge cache takes at least 24 KV reads, so with many open charts the reads can run out first. Map and chart both look back up to two slots when one is missing. A chart centred on a shared past moment asks for its slots one by one. Future columns use D-RAP only during a proton event.

Zooming and panning keep the global raster visible while the worker calculates a rectangular patch for the viewport. The underlying ionospheric model still uses a 5° grid.

### Rendering and compatibility

Open **About this model** to check the renderer and dimensions of the displayed map. The worker tries hardware WebGPU, then hardware WebGL 2. Both run a numerical self-test against Wasm. If the GPU becomes ready after the first frame, the worker redraws the current view automatically. Devices without a working accelerator keep using Wasm. A GPU rendering failure also falls back to Wasm without a reload.

| Renderer          | Global raster | Zoomed patch, longest side |
| ----------------- | ------------- | -------------------------- |
| WebGPU or WebGL 2 | 640 × 640     | 840 px                     |
| Wasm              | 320 × 320     | 420 px                     |

Rust computes the same CCIR grids and supplies the same P.1239 factors to all three renderers. Both GPU paths use the single-precision model in `web/engine/propagation.wgsl`. The build tool in `tools/shader` uses Naga to produce GLSL ES 3.00 for WebGL 2. Small differences are possible near hop transitions or between adjacent weather cells. Point inspection and the 48-hour chart always use the double-precision Rust implementation.

After a build, `npm run test:renderers` simulates missing and denied WebGPU access in Playwright. On a machine with a hardware adapter available to the test browser, `TEST_GPU=1 npm run test:renderers` also destroys the device and verifies recovery. Run `npm run benchmark:gpu` to compare raster values and timings on nine fixtures. Set `WEBGL=1 HEADED=1` for WebGL 2 benchmarks or delayed startup tests with a graphical browser. The benchmark includes GPU readback, excludes canvas painting and reports pipeline creation separately. The test scripts accept `CHROME_CHANNEL` and space-separated `GPU_FLAGS` for local browser configuration. The application uses the browser's normal settings.

### Without a connection

After one visit online the map opens and calculates without a connection. `web/sw.js` keeps the page, scripts, model and coastlines, about 0.8 MB. `vite.config.ts` lists them after each build and derives a version from their content. The page itself always comes from the server when it answers within four seconds, so a new release shows at once. The saved copy is for when it does not.

Measurements come from IndexedDB. The last ionosphere snapshot stands in for a missing one: its local corrections fade with age, and its effective flux holds for three days. Predicted Kp reaches as far as NOAA's table. After that only the season, the sun and the monthly flux remain. The status line shows "Offline" with the time of the data, "Old data" when the server has stopped collecting, or "typical conditions" when nothing recent is left. A visitor without a saved snapshot gets one the server kept 1, 3, 6, 12 or 24 hours ago. Flare absorption, sporadic E, aurora and Heard now need fresh data.

## Architecture

- **Rust library** with native tests, compiled to wasm32-unknown-unknown via wasm-bindgen. The engine ports FT8YL's projection, solar geometry, CCIR ionosphere, P.1239 deciles, F2 mode comparison, absorption, Kp weighting and raster generation. Source notices are under `public/`.
- **Browser Web Worker** owns Wasm and model state. Keep the model for one place, time and set of weather data. Reuse it across frequency changes. The Wasm fallback renders a coarse preview and refines it in cancellable strips. WebGPU dispatches a compute shader for the full raster. Transfer pixel buffers to the UI.
- **TypeScript, Vite and Canvas 2D** for controls, compositing and hit testing. Bundle outlines and model tables. Cache versioned assets locally and use IndexedDB for recently viewed weather snapshots.
- **Cloudflare Workers Static Assets** serves the frontend. A TypeScript Worker handles only the weather API and a scheduled collector.
- **Workers KV** stores shared NOAA inputs and derived Es estimates. No station coordinates, frequency selections or rendered maps are needed by the server.

## Path support

The model in `src/path.rs` tries every number of hops from the fewest possible up to eight and keeps the strongest. Each one scores

```
support = P(f / MUF) * (1 − S(loss, 30, 45)) * (1 − S(Kp, 4, 9) * (0.1 + 0.4 * S(|modip|, 45, 70)))
```

`S(x, a, b)` rises smoothly from 0 at `a` to 1 at `b`.

- **MUF** is the lowest of the hops, from the CCIR maps of foF2 and M(3000)F2. `P` is the probability that the frequency is supported (ITU-R P.533-14).
- **Loss** in dB adds 2 dB per ground bounce and the absorption at each crossing of the D layer, two per hop. A crossing takes `0.5 / cos(i) * (quiet + flare)`, where `i` is the angle from vertical at 90 km. The half is there because both terms count for a vertical round trip.
  - `quiet = 677.2 * (1 + 0.0037 * R12) / ((f + 1.2)^1.98 + 10.2) * cos(0.881 * z)^1.3`, where `z` is the zenith angle of the Sun. It is zero at night, from 102°. The frequency dependence is that of IONCAP and VOACAP.
  - `flare = (D-RAP / f)^1.5`, by day and night. D-RAP is NOAA's frequency in MHz that loses 1 dB.
  - The limits of 30 and 45 dB are this project's own.
- **Storms** take up to 10% everywhere and up to 50% where a hop reflects at high modified dip latitude. Modified dip is not geomagnetic latitude: Riga has 59.5° against 54.8°.

## Numerical reference

`tests/ft8yl.csv` contains 120 outputs from FT8YL commit `11c5003`, using Java PathMuf.Evaluator at 56.95° N, 24.1° E without D-RAP. Each row contains month, Unix milliseconds, MHz, east km, north km, support, MUF in MHz, loss in dB and hop count. The fixture uses F10.7 = 90 + 5 × month and Kp = month modulo 9. Native Rust and compiled Wasm tests compare all four outputs with absolute tolerance 0.000001. Agreement verifies the port, not real-world signal quality.

## Weather archive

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

### Kp

`kp` keeps the layout of NOAA's table, with changes made by `worker/kp.ts`. NOAA marks the whole current UTC day "estimated", including hours still ahead, and those values are its forecast. The collector labels unfinished intervals "predicted" and raises them to the level of any active [NOAA storm warning](https://services.swpc.noaa.gov/products/alerts.json). On 24 December 2026 the forecast gave Kp 2.3 to 3 for an afternoon that reached 4.7 to 5.7, while a Kp 5 warning was in force.

The live value is [Hp30](https://kp.gfz.de/en/) from GFZ Potsdam, a half-hourly planetary index on a scale like Kp. The newest half hour may be unfinished, so the higher of the last two counts, for 90 minutes from the start of the newest. Earlier half hours stand in until NOAA has measured the interval. Hp30 can peak above Kp and has no upper end, so it is capped at 9. If GFZ or the warnings fail, the rest of the series is stored without them.

### Space weather panel

The panel (`web/weather/space.ts`, `web/ui/spacePanel.ts`) explains conditions and does not change the model. SFI is the F10.7 that Penticton measured at its last local noon, or NOAA's forecast for a later day. The map keeps using the effective flux, which Details shows as "Used by the map".

`flux` combines NOAA's [measurements](https://services.swpc.noaa.gov/json/f107_cm_flux.json), [3-day prediction](https://services.swpc.noaa.gov/text/3-day-solar-geomag-predictions.txt) and [27-day outlook](https://services.swpc.noaa.gov/text/27-day-outlook.txt). The short prediction replaces the days it shares with the long one. A source that fails keeps its last values, which carry their own dates.

Kp history, storms, the A index and the Kp forecast come from `kp`, which holds a week of NOAA's three-hour values. Storm levels G1–G5 use measured Kp or NOAA's forecast of it. Hp30 at storm level is called "High". The A index is the mean of the last eight ap values and equals NOAA's daily estimate at midnight. The highest Kp needs all but two of its intervals.

The summary is a fixed set of sentences, at most three: flare or proton absorption, geomagnetic activity, a storm, and a flux change of 10% or more. A storm that NOAA expects within a day comes before one that has passed, and is mentioned if it is worse than the present. A past storm is mentioned for three days, or one day for G1. These limits are no estimate of recovery. The flux trend looks two days ahead within one forecast issue, or three days back. For a past moment the panel uses only what was measured by then.

### Heard now

`/api/heard/<slot>` lists pairs of Maidenhead fields with WSPR contacts in the 20 minutes before the slot, from [wspr.live](https://wspr.live/). One fixed query covers the whole world, takes a fraction of a second and returns about 7 KB. The edge keeps the answer for ten minutes, so visitors never reach wspr.live directly, and nothing is written to KV. A failure is remembered for one minute. Only pairs with at least three stations at each end are returned, without callsigns. The browser picks the links to its own field, which it never sends. A selected path uses the same answer: the readout names the pairs between its two fields on the tuned band, and a dot marks every band with contacts in the Now column of the chart. Below that the page says "Too few reports", which does not mean a closed band. A visitor costs one Worker request per ten minutes while the layer is on or a path is selected. wspr.live allows free, non-commercial projects.

### Year planner

**Year** in the chart of a selected path shows every UTC hour of the coming twelve months on the tuned band. It uses the monthly CCIR maps with the sun of the 15th, Kp 2 and the solar flux of NOAA's solar cycle forecast for that month, without live corrections. All bands are calculated at once, so tuning only recolours it.

### Beacons

The 18 beacons of the [NCDXF/IARU International Beacon Project](https://www.ncdxf.org/beacon/) take turns of ten seconds on 14.100, 18.110, 21.150, 24.930 and 28.200 MHz. The optional layer marks them all and highlights the one scheduled on the tuned band, from the published order and the clock of the device. It needs no connection. Some beacons are silent for long periods, so it says "scheduled", not "on air". A click near a beacon selects its path. `web/beacons.ts` holds the order and places.

### Chance of being heard

The map opens in this view and assumes 100 W of FT8 until the visitor enters a power under **My station**. For a selected destination it estimates how often a typical multiband WSPR receiver there would decode the station at least once in ten minutes. Mode, antenna type, height and wire length are optional, and everything stays in `localStorage`. `web/chance.ts` holds the model. The switch on the map colours both the map and the 48-hour chart by path support or by this chance, from 0% to 55% and more. The chance is worked out for every pixel and takes the place of path support in the raster, on the GPU or from the path that Wasm keeps for each pixel. The chart keeps the modelled path of every cell, so station changes only recolour it.

The estimate adds the transmitter power to a table by band and distance, then corrects it for modelled absorption and frequency over MUF, with straight lines between the fitted points. It treats real stations as scattered around that value by 20 dB, so it gives a chance, not a signal report. It was fitted to about 590,000 heard and unheard pairs of four-character squares, a random 35% of the 1.7 million used to score it. They come from 112 ten-minute slots at 03, 09, 15 and 21 UTC between 22 November and 21 December 2026.

Stations that hear nothing, or that nobody hears, leave no reports. Counting only reported stations made closed bands look open. Receivers are therefore squares that report three or more bands at once, counted on every band they reported within 12 hours. Unheard senders are represented by beacons that were heard on the same band both before and after the slot. Only 40, 30 and 20 m had enough of them, so the other bands lack this correction.

On receivers left out of the fit, it put a heard path above an unheard one with the same slot, band and similar distance in 75.5% of pairs. Band, distance and power alone reach 60.9%, the map score 64.4% and guessing 50%. Estimates up to 60% matched the share actually heard within 2 points. Above that they were too high, so the page only says "over 55%". At 1.5 times the MUF and above, each band was within 3 points.

Above Kp 4 the chance falls on paths with a reflection point at high modified dip latitude, by up to 40% at Kp 9. This is the high-latitude part of the storm factor in path support. The fit had no storms, so the size is an assumption. In the storm of 23 and 24 December 2026, high-latitude paths were heard 33% to 51% as often as estimated in the three slots at Kp 5 and above, though quiet days ranged from 29% to 108%. Low latitudes lost nothing, so the flat 10% that path support takes everywhere is left out. With it the ranking got worse (52.0% against 53.2% without any factor). The high-latitude part alone made no difference that four slots can show (53.1%).

Three parts are unchecked. The other modes use the WSPR fit with the stronger signal they need: −21 dB for FT8, −17.5 for FT4, −15 for CW and +10 for SSB, against −29 for WSPR. CW and SSB also assume that someone is listening on the frequency. The antenna correction uses textbook figures against a half-wave wire 10 m up, because WSPR reports do not describe antennas. Flare absorption counts in full, because the fit saw no D-RAP data. The data cover one winter month.

The same data were used to test separate bounce losses for sea and land. Signals were 0.27 dB stronger per sea bounce (95% range −0.06 to +0.61), no more than expected by chance, and the scores did not improve. The model keeps 2 dB per bounce.

### Ionosphere snapshot

Each `ion/<slot>` value is a compact product for the browser. It never contains upstream records. A second Cron Trigger collects it one minute after the other feeds, because receiving and parsing GloTEC uses much of the CPU limit for one invocation. Its sources fail independently. When flux or GloTEC fails, the collector copies the value from the newest snapshot of the last six hours. GloTEC counts until six hours after its valid time. Any other missing field means the browser does without it.

`flux` holds a week of hourly [effective solar flux](https://prop.kc2g.com/api/essn.json) that KC2G fits to ionosonde measurements. It is computed from their sunspot number, because their own flux uses a different curve from the model. It replaces the monthly F10.7 prediction because the CCIR maps respond to the state of the ionosphere and a monthly prediction can miss it by a wide margin. The last value holds for three days. Outside that range the model uses the monthly prediction, then 120.

`f2` holds foF2 and data coverage from [NOAA GloTEC](https://www.swpc.noaa.gov/products/glotec), resampled from a 2.5 MB file to the 5° model nodes. It arrives about 30 minutes after its valid time. Rust turns it into a ratio against CCIR at that time and applies the ratio at the requested time, so the daily cycle still comes from CCIR. The ratio is weighted by coverage, because GloTEC falls back on its own background model where it has no data. Some files have a few empty cells, which count as no coverage. A file with more than 5% empty cells is rejected. It fades with a six-hour time constant in forecasts.

GloTEC earns its share of the CPU limit. A test used WSPR reports from four hours a day between 22 November and 21 December 2026. It took paths heard on one day but not on another at the same hour and asked whether the model gave more support on the right day. Guessing scores 50%. GloTEC scored 54.6%, effective flux alone 51.8% (difference 2.9 points, 95% range 2.2 to 3.6). This says nothing about other seasons yet.

`regions` holds foF2 and M(3000)F2 from fresh GIRO ionosondes, averaged in two-degree bins and rounded to 0.1 MHz and 0.05. Rust compares them with the GloTEC-adjusted model and spreads each remaining error over about 1,500 km. The model counts as one observation in that average, so a single ionosonde moves its own location halfway. The same six-hour fade applies.

Kp still lowers support during storms. Measurements already include some of that storm effect, so support may be too low near measured regions when Kp exceeds 4.

### Sporadic E

The optional Es layer uses [GIRO](https://giro.uml.edu/didbase/RulesOfTheRoad.html) observations via KC2G. Restrict collection to GIRO records with positive foEs, nonzero confidence codes (including the -1 sentinel), and ages of 0–20 minutes. Average foEs in two-degree bins and store them as `cells` in the ionosphere snapshot. Convert to a reference single-hop MUF at 2,000 km with a spherical 110 km shell and round to 2 MHz bands. Store only this derived product in KV. The displayed UTC stamp identifies the collection slot. Allow up to 20 minutes of snapshot fallback, so the oldest input could be 40 minutes old.

For a selected path, Rust finds the nearest sampled bin centre within 200 km of its great-circle midpoint. It rescales reference MUF by the ratio of secants of incidence at the shell, rejecting paths beyond the geometric horizon. Height, bin size, age and proximity cutoffs are modelling assumptions. Circles indicate sampled regions, with a minimum marker size for visibility. A white dot marks a centre usable as a single-hop midpoint. Tap it to select a destination at twice the distance along the same bearing, or use the Es path button to cycle through these destinations. The selected frequency can still exceed the estimated MUF. Sparse or missing data cannot establish that a band is closed. Es is independent of the F2 model and has no forecast. DIAS is used for manual spot checks only.

Expose read-only same-origin endpoints for the three series (`kp`, `solar` and `flux`) and individual grid snapshots. Restrict requests to known products and recent UTC slots. Cache shared responses at the edge, tolerate [KV propagation delay](https://developers.cloudflare.com/kv/concepts/how-kv-works/), and fall back to a preceding valid slot. The browser asks for a slot only once it is three minutes old, and a missing one is an empty 204 answer. Fetch historical grids on demand after scrubbing settles. Avoid downloading an entire day of aurora on startup.

## Time semantics

- **Past** reconstructs conditions using observed Kp, effective solar flux, and archived grids. These are reconstructed model conditions. No radio receptions are logged. The archive fills over its first day. Label missing inputs and never substitute today's live grid for an unavailable historical one.
- **Now** uses the freshest applicable inputs. Preserve FT8YL's expiry rules for D-RAP and aurora. Distinguish Hp30 and observed, estimated, predicted and warned Kp. If solar data is unavailable, label the fallback F10.7 of 120.
- **Future** recomputes solar position, twilight, ionosphere and quiet-day absorption at the chosen UTC time with forecast Kp and active storm warnings. The effective flux holds its last value and is labelled "Held". Omit unknown flare absorption. During a proton event (NOAA's proton message, from 10 pfu) keep the newest D-RAP grid without its X-ray part, for up to three days. It fades by NOAA's [recovery formula](https://www.spaceweather.gov/content/global-d-region-absorption-prediction-documentation), to about a third after a day, and follows the sun: night gets a quarter of the daylight absorption, which is an assumption. The fade starts from the newest value, so a growing event is underestimated. It was checked with made-up grids only, for lack of a recent event. Show [aurora](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) only within the available forecast window. It is an independent layer.

## Deployment

The production Worker `propotrack` serves [propo.yl3ask.radio](https://propo.yl3ask.radio) on its Cloudflare custom domain. The `WEATHER` binding points at `propotrack-weather`. Two Cron Triggers each run every five minutes UTC. The workers.dev and version preview URLs are disabled.

For updates, run `npm run check` to rebuild and test, then `npx wrangler deploy --dry-run` to verify packaging. For a live release, authenticate Wrangler for the account containing yl3ask.radio and run `npx wrangler deploy`. CI does not deploy. Verify the release with `MAP_URL=https://propo.yl3ask.radio npm run smoke` and check for new timestamped D-RAP keys with `npx wrangler kv key list --binding WEATHER --remote --prefix drap/` after the next tick.

## Deployment constraints

[Static requests](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) are free and unlimited. Budget for [100,000 Worker requests/day and 10 ms CPU per invocation](https://developers.cloudflare.com/workers/platform/limits/) and [100,000 KV reads/day, 1,000 writes/day and 1 GB storage](https://developers.cloudflare.com/kv/platform/limits/) shared with other account usage. Check usage under real traffic. The static model should remain usable when the API is unavailable.

## Related projects

- **[FT8YL](https://github.com/skakri/FT8YL)** is an Android app for FT8 and FT4. It can show Propotrack's MUF and Sporadic E on its map.
- **[Digibrig](https://github.com/skakri/digibrig)** is a router that connects the radio to FT8YL or a computer over the network.

## License

The code is available under the [MIT license](LICENSE). Bundled data and code from other projects keep their own terms: [FT8YL](public/ft8yl.txt), [CCIR maps](public/ccir.txt) and [other sources](public/sources.txt). Measurements served by the site belong to their providers. GIRO data in particular is limited to non-commercial use.
