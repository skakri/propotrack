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
- `npx playwright install chromium` then `npm run smoke` exercises the production bundle. Set `MAP_URL=http://localhost:8787` to include local KV. Set `CHROME_CHANNEL=chrome` to use installed Chrome. `node --test-name-pattern=beacons tests/smoke.mjs` runs one browser test after a build.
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

**Share → Image** makes a PNG of the map as it is on the screen, with the grid, frequency, time, path details, legend and logo. It can be copied or saved, and is drawn in the browser (`web/share/card.ts`).

### Reading a path

Click or tap a destination to compare ten band presets over 49 hourly samples centred on the current time. Amber through green indicates increasing model support. Hover or focus a cell for its UTC date, score and inputs. Select it to tune the map to that band and time. On mobile, scroll the chart horizontally. Arrow keys move between cells and Enter selects one.

A separate Wasm worker shares the solar and Kp series across all hours. `/api/drap-day/<slot>` and `/api/ion-day/<slot>` each return all 24 past columns, which saves Worker requests. One request for both would exceed the CPU limit of the Free plan. An archive missing from the edge cache takes at least 24 KV reads, so with many open charts the reads can run out first. Map and chart both look back up to two slots when one is missing. A chart centred on a shared past moment asks for its slots one by one. Future columns use D-RAP only during a proton event.

Zooming and panning keep the global raster visible while the worker calculates a rectangular patch for the viewport. The underlying ionospheric model still uses a 5° grid.

### Beacons

The 18 beacons of the [NCDXF/IARU International Beacon Project](https://www.ncdxf.org/beacon/) take turns of ten seconds on 14.100, 18.110, 21.150, 24.930 and 28.200 MHz. The optional layer marks them all and highlights the one scheduled on the tuned band, from the published order and the clock of the device. It needs no connection. Some beacons are silent for long periods, so it says "scheduled", not "on air". A click near a beacon selects its path. `web/layers/schedule.ts` holds the order and places.

### Rendering and compatibility

Open **About this model** to check the renderer and dimensions of the displayed map. The worker tries hardware WebGPU, then hardware WebGL 2. Both run a numerical self-test against Wasm. If the GPU becomes ready after the first frame, the worker redraws the current view automatically. Devices without a working accelerator keep using Wasm. A GPU rendering failure also falls back to Wasm without a reload.

| Renderer          | Global raster | Zoomed patch, longest side |
| ----------------- | ------------- | -------------------------- |
| WebGPU or WebGL 2 | 640 × 640     | 840 px                     |
| Wasm              | 320 × 320     | 420 px                     |

Rust computes the same CCIR grids and supplies the same P.1239 factors to all three renderers. Both GPU paths use the single-precision model in `web/engine/propagation.wgsl`. The build tool in `tools/shader` uses Naga to produce GLSL ES 3.00 for WebGL 2. Small differences are possible near hop transitions or between adjacent weather cells. Point inspection and the 48-hour chart always use the double-precision Rust implementation.

After a build, `npm run test:renderers` simulates missing and denied WebGPU access in Playwright. On a machine with a hardware adapter available to the test browser, `TEST_GPU=1 npm run test:renderers` also destroys the device and verifies recovery. Run `npm run benchmark:gpu` to compare raster values and timings on 11 fixtures. Set `WEBGL=1 HEADED=1` for WebGL 2 benchmarks or delayed startup tests with a graphical browser. The benchmark includes GPU readback, excludes canvas painting and reports pipeline creation separately. The test scripts accept `CHROME_CHANNEL` and space-separated `GPU_FLAGS` for local browser configuration. The application uses the browser's normal settings.

### Without a connection

After one visit online the map opens and calculates without a connection. `web/sw.js` keeps the page, scripts, model and coastlines, about 0.8 MB. `vite.config.ts` lists them after each build and derives a version from their content. The page itself always comes from the server when it answers within four seconds, so a new release shows at once. The saved copy is for when it does not.

Measurements come from IndexedDB. The last ionosphere snapshot stands in for a missing one: its local corrections fade with age, and its effective flux holds for three days. Predicted Kp reaches as far as NOAA's table. After that only the season, the sun and the monthly flux remain. The status line shows "Offline" with the time of the data, "Old data" when the server has stopped collecting, or "typical conditions" when nothing recent is left. A visitor without a saved snapshot gets one the server kept 1, 3, 6, 12 or 24 hours ago. Flare absorption, sporadic E, aurora and Heard now need fresh data.

## Architecture

[docs/model.md](docs/model.md) explains the model with its formulas and tests, [docs/weather.md](docs/weather.md) the data it uses.

- **Rust library** with native tests, compiled to wasm32-unknown-unknown via wasm-bindgen. The engine ports FT8YL's projection, solar geometry, CCIR ionosphere, P.1239 deciles, F2 mode comparison, absorption, Kp weighting and raster generation. Source notices are under `public/`.
- **Browser Web Worker** owns Wasm and model state. Keep the model for one place, time and set of weather data. Reuse it across frequency changes. The Wasm fallback renders a coarse preview and refines it in cancellable strips. WebGPU dispatches a compute shader for the full raster. Transfer pixel buffers to the UI.
- **TypeScript, Vite and Canvas 2D** for controls, compositing and hit testing. Bundle outlines and model tables. Cache versioned assets locally and use IndexedDB for recently viewed weather snapshots.
  - `web/main.ts` connects the parts, `state.ts` holds what the visitor chose and `request.ts` decides when the engine draws.
  - `map`, `forecast`, `space`, `station`, `places`, `layers` and `share` hold one feature each, with its styles. The other folders use a feature only through its entrance, which `tests/modules.test.ts` lists and checks. `page` holds the smaller controls.
  - Features build on `engine`, `weather` and `shared`, which do not depend on them.
- **Cloudflare Workers Static Assets** serves the frontend. A TypeScript Worker handles only the weather API and a scheduled collector.
- **Workers KV** stores shared NOAA inputs and derived Es estimates. No station coordinates, frequency selections or rendered maps are needed by the server.

## Deployment

The production Worker `propotrack` serves [propo.yl3ask.radio](https://propo.yl3ask.radio) on its Cloudflare custom domain. The `WEATHER` binding points at `propotrack-weather`. Two Cron Triggers each run every five minutes UTC. The workers.dev and version preview URLs are disabled.

For updates, run `npm run check` to rebuild and test, then `npx wrangler deploy --dry-run` to verify packaging. For a live release, authenticate Wrangler for the account containing yl3ask.radio and run `npx wrangler deploy`. CI does not deploy. Verify the release with `MAP_URL=https://propo.yl3ask.radio npm run smoke` and check for new timestamped D-RAP keys with `npx wrangler kv key list --binding WEATHER --remote --prefix drap/` after the next tick.

[Static requests](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) are free and unlimited. Budget for [100,000 Worker requests/day and 10 ms CPU per invocation](https://developers.cloudflare.com/workers/platform/limits/) and [100,000 KV reads/day, 1,000 writes/day and 1 GB storage](https://developers.cloudflare.com/kv/platform/limits/) shared with other account usage. Check usage under real traffic. The static model should remain usable when the API is unavailable.

## Related projects

- **[FT8YL](https://github.com/skakri/FT8YL)** is an Android app for FT8 and FT4. It can show Propotrack's MUF and Sporadic E on its map.
- **[Digibrig](https://github.com/skakri/digibrig)** is a router that connects the radio to FT8YL or a computer over the network.

## License

The code is available under the [MIT license](LICENSE). Bundled data and code from other projects keep their own terms: [FT8YL](public/ft8yl.txt), [CCIR maps](public/ccir.txt) and [other sources](public/sources.txt). Measurements served by the site belong to their providers. GIRO data in particular is limited to non-commercial use.
