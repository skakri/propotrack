# The model

How the map and the chart get their numbers. The weather data they use are described in [weather.md](weather.md).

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

## Chance of being heard

The map opens in this view and assumes 100 W of FT8 until the visitor enters a power under **My station**. For a selected destination it estimates how often a typical multiband WSPR receiver there would decode the station at least once in ten minutes. Mode, antenna type, height and wire length are optional, and everything stays in `localStorage`. `web/engine/chance.ts` holds the model. The switch on the map colours both the map and the 48-hour chart by path support or by this chance, from 0% to 55% and more. The chance is worked out for every pixel and takes the place of path support in the raster, on the GPU or from the path that Wasm keeps for each pixel. The fit has no paths under 200 km, so that area is hatched while the map shows the chance. The chart keeps the modelled path of every cell, so station changes only recolour it.

The estimate adds the transmitter power to a table by band and distance, then corrects it for modelled absorption and frequency over MUF, with straight lines between the fitted points. It treats real stations as scattered around that value by 20 dB, so it gives a chance, not a signal report. It was fitted to about 590,000 heard and unheard pairs of four-character squares, a random 35% of the 1.7 million used to score it. They come from 112 ten-minute slots at 03, 09, 15 and 21 UTC between 22 November and 21 December 2026.

Stations that hear nothing, or that nobody hears, leave no reports. Counting only reported stations made closed bands look open. Receivers are therefore squares that report three or more bands at once, counted on every band they reported within 12 hours. Unheard senders are represented by beacons that were heard on the same band both before and after the slot. Only 40, 30 and 20 m had enough of them, so the other bands lack this correction.

On receivers left out of the fit, it put a heard path above an unheard one with the same slot, band and similar distance in 75.5% of pairs. Band, distance and power alone reach 60.9%, the map score 64.4% and guessing 50%. Estimates up to 60% matched the share actually heard within 2 points. Above that they were too high, so the page only says "over 55%". At 1.5 times the MUF and above, each band was within 3 points.

Above Kp 4 the chance falls on paths with a reflection point at high modified dip latitude, by up to 40% at Kp 9. This is the high-latitude part of the storm factor in path support. The fit had no storms, so the size is an assumption. In the storm of 23 and 24 December 2026, high-latitude paths were heard 33% to 51% as often as estimated in the three slots at Kp 5 and above, though quiet days ranged from 29% to 108%. Low latitudes lost nothing, so the flat 10% that path support takes everywhere is left out. With it the ranking got worse (52.0% against 53.2% without any factor). The high-latitude part alone made no difference that four slots can show (53.1%).

Three parts are unchecked. The other modes use the WSPR fit with the stronger signal they need: −21 dB for FT8, −17.5 for FT4, −15 for CW and +10 for SSB, against −29 for WSPR. CW and SSB also assume that someone is listening on the frequency. The antenna correction uses textbook figures against a half-wave wire 10 m up, because WSPR reports do not describe antennas. Flare absorption counts in full, because the fit saw no D-RAP data. It is what flares add to the path that is strongest without them, so more absorption cannot raise the chance. The data cover one winter month.

The same data were used to test separate bounce losses for sea and land. Signals were 0.27 dB stronger per sea bounce (95% range −0.06 to +0.61), no more than expected by chance, and the scores did not improve. The model keeps 2 dB per bounce.

## Year planner

**Year** in the chart of a selected path shows every UTC hour of the coming twelve months on the tuned band. It uses the monthly CCIR maps with the sun of the 15th, Kp 2 and the solar flux of NOAA's solar cycle forecast for that month, without live corrections. All bands are calculated at once, so tuning only recolours it.

## Time semantics

- **Past** reconstructs conditions using observed Kp, effective solar flux, and archived grids. These are reconstructed model conditions. No radio receptions are logged. The archive fills over its first day. Label missing inputs and never substitute today's live grid for an unavailable historical one.
- **Now** uses the freshest applicable inputs. Preserve FT8YL's expiry rules for D-RAP and aurora. Distinguish Hp30 and observed, estimated, predicted and warned Kp. If solar data is unavailable, label the fallback F10.7 of 120.
- **Future** recomputes solar position, twilight, ionosphere and quiet-day absorption at the chosen UTC time with forecast Kp and active storm warnings. The effective flux holds its last value and is labelled "Held". Omit unknown flare absorption. During a proton event (NOAA's proton message, from 10 pfu) keep the newest D-RAP grid without its X-ray part, for up to three days. It fades by NOAA's [recovery formula](https://www.spaceweather.gov/content/global-d-region-absorption-prediction-documentation), to about a third after a day, and follows the sun: night gets a quarter of the daylight absorption, which is an assumption. The fade starts from the newest value, so a growing event is underestimated. It was checked with made-up grids only, for lack of a recent event. Show [aurora](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) only within the available forecast window. It is an independent layer.

## Numerical reference

`tests/ft8yl.csv` contains 120 outputs from FT8YL commit `11c5003`, using Java PathMuf.Evaluator at 56.95° N, 24.1° E without D-RAP. Each row contains month, Unix milliseconds, MHz, east km, north km, support, MUF in MHz, loss in dB and hop count. The fixture uses F10.7 = 90 + 5 × month and Kp = month modulo 9. Native Rust and compiled Wasm tests compare all four outputs with absolute tolerance 0.000001. Agreement verifies the port, not real-world signal quality.
