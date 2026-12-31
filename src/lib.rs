mod es;
mod geo;
mod ion;
mod path;
use crate::{
    geo::{Home, Point, RIM},
    ion::Ion,
    path::Model,
};
use wasm_bindgen::prelude::*;

fn hour(time: f64) -> f64 {
    (time / 60000.).floor().rem_euclid(1440.) / 60.
}

// UTC month from 1 to 12, counting the days of each 400 years from 1 March.
// https://howardhinnant.github.io/date_algorithms.html#civil_from_days
fn month(time: f64) -> usize {
    let day = ((time / 86400e3).floor() as i64 + 719468).rem_euclid(146097);
    let year = (day - day / 1460 + day / 36524 - day / 146096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    ((5 * day + 2) / 153 + 2) as usize % 12 + 1
}

#[wasm_bindgen]
pub struct Engine {
    model: Model,
    home: Point,
    from: Home,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new(lat: f64, lon: f64, time: f64, flux: f64, kp: f64, drap: &[f32]) -> Self {
        let home = Point { lat, lon };
        let sun = Point::sun(time);
        Self {
            home,
            from: Home::new(home, sun),
            model: Model {
                ion: Ion::new(month(time), hour(time), flux),
                sun,
                kp,
                drap: drap.to_vec(),
                light: path::table(),
                flares: drap.iter().any(|&f| f > 0.),
            },
        }
    }

    // Pull the F2 layer towards measurements: a foF2 grid valid at `time`, then regional
    // ionosonde averages observed at `observed`. Call before reading layers().
    pub fn assimilate(
        &mut self,
        weight: f64,
        time: f64,
        fo: &[f32],
        cover: &[f32],
        observed: f64,
        regions: &[f64],
    ) {
        let ion = &mut self.model.ion;
        let model = |time| ion.at(month(time), hour(time));
        let mut correction = model(time).correction(fo, cover);
        let mut then = model(observed);
        then.apply(&correction, 1.);
        then.refine(&mut correction, regions);
        ion.apply(&correction, weight);
    }

    // The GPU receives the same model tables as the double-precision evaluator.
    pub fn layers(&self) -> Vec<f32> {
        self.model.ion.layers().to_vec()
    }

    pub fn modip_grid() -> Vec<f32> {
        Ion::modip_grid()
    }

    pub fn factors(&self) -> Vec<f32> {
        self.model.ion.factors()
    }

    pub fn parameters(&self) -> Vec<f32> {
        let model = &self.model;
        let (s, c) = self.home.lat.to_radians().sin_cos();
        let sun = model.sun.lat.to_radians();
        // Two vec4s in Parameters (propagation.wgsl).
        [
            s,
            c,
            self.home.lon,
            model.ion.hour,
            sun,
            model.sun.lon,
            model.ion.r12,
            model.kp,
        ]
        .map(|x| x as f32)
        .to_vec()
    }

    pub fn es_max_hop() -> f64 {
        es::max_hop()
    }

    pub fn es_muf(&self, x: f64, y: f64, regions: &[f64]) -> Option<f64> {
        es::estimate(&self.from.ray(x, y), regions)
    }

    // Position, support, and the MUF, loss and hops of the strongest mode, first with flares and then
    // without them. The last two values belong to the mode without flares: the storm on it, and the
    // loss that flares would add to it.
    pub fn inspect(&self, x: f64, y: f64, mhz: f64) -> Vec<f64> {
        let ray = self.from.ray(x, y);
        let p = ray.at(1.);
        let [m, calm] = self.model.best(&ray, mhz);
        let mut info = vec![p.lat, p.lon, m.support];
        info.extend(
            [m, calm]
                .iter()
                .flat_map(|m| [m.muf, m.loss, m.hops as f64]),
        );
        info.extend([calm.storm, calm.flare]);
        info
    }

    // RGBA channels carry support, night, aurora and coverage for Canvas compositing. Unless empty,
    // `paths` receives MUF, loss and hops without flares, the loss that flares add and the storm, for
    // colour() in chance.ts.
    #[allow(clippy::too_many_arguments)]
    pub fn rows(
        &self,
        mhz: f64,
        size: usize,
        start: usize,
        end: usize,
        aurora: &[u8],
        window: &[f64],
        paths: &mut [f32],
    ) -> Vec<u8> {
        let mut paths = paths.chunks_exact_mut(5);
        // Render arbitrary rectangles in the same projection as the global preview.
        let (left, top, width, height, rows) = match window {
            &[x, y, w, h, count] => (x, y, w, h, count),
            _ => (-1., -1., 2., 2., size as f64),
        };
        let mut pixels = Vec::with_capacity((end - start) * size * 4);
        for row in start..end {
            let y = top + (row as f64 + 0.5) * height / rows;
            for col in 0..size {
                let x = left + (col as f64 + 0.5) * width / size as f64;
                let ray = self.from.ray(x * RIM, -y * RIM);
                let path = paths.next();
                if ray.distance > RIM {
                    pixels.extend([0; 4]);
                    continue;
                }
                let p = ray.at(1.);
                let zenith = ray
                    .sunlight(ray.turn(1.))
                    .clamp(-1., 1.)
                    .acos()
                    .to_degrees();
                let night = ((zenith - 85.) / 20.).clamp(0., 1.);
                let modes = self.model.best(&ray, mhz);
                let score = modes[0].support;
                if let Some(path) = path {
                    let near = ray.clamped();
                    let [_, calm] = if near.distance == ray.distance {
                        modes
                    } else {
                        self.model.best(&near, mhz)
                    };
                    path.copy_from_slice(
                        &[
                            calm.muf,
                            calm.loss,
                            calm.hops as f64,
                            calm.flare,
                            calm.storm,
                        ]
                        .map(|v| v as f32),
                    );
                }
                pixels.extend([
                    // The map shows the square root. Rounding that keeps faint steps invisible.
                    (score.sqrt() * 255.).round() as u8,
                    (night * 255.) as u8,
                    glow(aurora, p.lat, p.lon),
                    255,
                ]);
            }
        }
        pixels
    }
}

// OVATION gives whole percents per degree. Blend them, with 65% as full colour.
fn glow(grid: &[u8], lat: f64, lon: f64) -> u8 {
    let (x, y) = (lon.rem_euclid(360.), lat + 90.);
    let (column, row) = (x.floor(), y.floor().clamp(0., 179.));
    let at = |i: usize, j: usize| {
        let index = (column as usize + i) % 360 * 181 + row as usize + j;
        grid.get(index).copied().unwrap_or_default() as f64
    };
    let (u, v) = (x - column, y - row);
    let value =
        (at(0, 0) * (1. - u) + at(1, 0) * u) * (1. - v) + (at(0, 1) * (1. - u) + at(1, 1) * u) * v;
    (value / 65. * 255.).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_ft8yl() {
        let mut engine = None;
        let mut previous = 0.;
        for line in include_str!("../tests/ft8yl.csv").lines() {
            let v: Vec<f64> = line.split(',').map(|s| s.parse().unwrap()).collect();
            if previous != v[1] {
                engine = Some(Engine::new(
                    56.95,
                    24.1,
                    v[1],
                    90. + v[0] * 5.,
                    v[0] % 9.,
                    &[],
                ));
                previous = v[1];
            }
            let out = engine.as_ref().unwrap().inspect(v[3], v[4], v[2]);
            for (actual, expected) in out[2..].iter().zip(&v[5..]) {
                assert!((actual - expected).abs() < 1e-6, "{line}: {out:?}");
            }
        }
    }

    #[test]
    fn one_look_gives_the_path_with_and_without_flares() {
        let flare: Vec<f32> = (0..8100).map(|i| (i % 90) as f32 / 3.).collect();
        // In December, March and June.
        for (lat, lon, time, kp) in [
            (56.95, 24.1, 1797768000000., 2.),
            (-33.9, 151.2, 1797768000000., 6.),
            (0., -78.5, 1773576000000., 9.),
            (70., -160., 1781524800000., 4.5),
        ] {
            let engine = |drap: &[f32]| Engine::new(lat, lon, time, 120., kp, drap);
            let (live, calm) = (engine(&flare), engine(&[]));
            for i in 0..400 {
                let (x, y) = (
                    (i % 20) as f64 * 1390. - 13200.,
                    (i / 20) as f64 * 1390. - 13200.,
                );
                for mhz in [1.84, 7.074, 21.074] {
                    let (a, b) = (live.inspect(x, y, mhz), calm.inspect(x, y, mhz));
                    assert_eq!(a[6..9], b[3..6]);
                    assert_eq!(b[6..9], b[3..6]);
                    assert_eq!(a[9], b[9]);
                    assert!(a[4] >= a[7] || a[5] != a[8]);
                }
            }
        }
    }

    // On a path due north the crossings differ from the station only in latitude.
    #[test]
    fn a_flare_adds_loss_only_where_the_path_crosses_the_d_layer() {
        let (lat, lon, km, mhz) = (-41., 50., 2000., 7.);
        let r = 6371.393;
        let half: f64 = km / 2. / r;
        let elevation = (half.cos() - r / (r + 300.)).atan2(half.sin());
        let incidence = (r * elevation.cos() / (r + 90.)).asin();
        let across = 90. - (elevation + incidence).to_degrees();
        let near = lat + across;
        let far = lat + (2. * half).to_degrees() - across;
        let cell = |lat: f64| ((90. - lat) / 2.) as usize * 90 + ((lon + 180.) / 4.) as usize;
        let added = |cell: usize| {
            let mut drap = vec![0.; 8100];
            drap[cell] = 10.;
            let info = Engine::new(lat, lon, 1797768000000., 120., 0., &drap).inspect(0., km, mhz);
            assert_eq!([info[5], info[8]], [1., 1.]);
            info[4] - info[7]
        };
        let expected = (10_f64 / mhz).powf(1.5) * 0.5 / incidence.cos();
        for crossing in [cell(near), cell(far)] {
            assert!((added(crossing) - expected).abs() < 1e-9);
            for other in [crossing - 90, crossing - 1, crossing + 1, crossing + 90] {
                assert_eq!(added(other), 0.);
            }
        }
        assert_eq!(added(cell(lat)), 0.);
    }

    // Around the subsolar point the distance is the zenith angle.
    #[test]
    fn night_falls_between_85_and_105_degrees() {
        let time = 1797768000000.;
        let sun = Point::sun(time);
        let engine = Engine::new(sun.lat, sun.lon, time, 120., 0., &[]);
        for (zenith, night) in [
            (84.9, 0),
            (90.1, 65),
            (95.1, 128),
            (100.1, 192),
            (105.1, 255),
        ] {
            let window = [zenith / 180., 0., 0., 0., 1.];
            assert_eq!(engine.rows(7., 1, 0, 1, &[], &window, &mut [])[1], night);
        }
    }

    #[test]
    fn assimilation_follows_coverage_and_weight() {
        let time = 1797768000000.;
        let engine = || Engine::new(50., 10., time, 100., 0., &[]);
        let base = engine().layers();
        // Twice the modelled foF2 everywhere, observed only in the northern hemisphere.
        let fo: Vec<f32> = (0..37 * 72)
            .map(|k| 2. * base[2 * (k / 72 * 73 + k % 72)])
            .collect();
        let cover: Vec<f32> = (0..37 * 72)
            .map(|k| if k / 72 > 18 { 1. } else { 0. })
            .collect();
        let ratio = |weight, lat: usize, lon: usize| {
            let mut engine = engine();
            engine.assimilate(weight, time, &fo, &cover, time, &[]);
            let i = 2 * (lat * 73 + lon);
            engine.layers()[i] / base[i]
        };
        assert!((ratio(1., 28, 72) - 2.).abs() < 1e-3);
        assert!((ratio(0.5, 28, 0) - 2_f32.sqrt()).abs() < 1e-3);
        assert_eq!(ratio(1., 8, 40), 1.);
        // Malformed grids leave the model alone.
        let mut unchanged = engine();
        unchanged.assimilate(1., time, &fo[1..], &cover, time, &[]);
        assert_eq!(unchanged.layers(), base);
    }

    #[test]
    fn regions_correct_both_layers_nearby_and_fade_with_distance() {
        let time = 1797768000000.;
        let engine = || Engine::new(50., 10., time, 100., 0., &[]);
        let base = engine().layers();
        let node = |lat: usize, lon: usize| 2 * (lat * 73 + lon);
        // A region on the node at 50 N, 10 E reading twice the foF2 and 1.1 times M(3000)F2.
        let i = node(28, 38);
        let region = [50., 10., 2. * base[i] as f64, 1.1 * base[i + 1] as f64];
        let ratio = |regions: &[f64], j: usize| {
            let mut engine = engine();
            engine.assimilate(1., time, &[], &[], time, regions);
            engine.layers()[j] / base[j]
        };
        // One region shares its weight equally with the model.
        assert!((ratio(&region, i) - 2_f32.sqrt()).abs() < 1e-3);
        assert!((ratio(&region, i + 1) - 1.1_f32.sqrt()).abs() < 1e-3);
        let near = ratio(&region, node(28, 40));
        assert!(near > 1.05 && near < 1.41);
        assert!((ratio(&region, node(8, 0)) - 1.).abs() < 1e-3);
        // Zero marks an unknown M(3000)F2.
        let partial = [region[0], region[1], region[2], 0.];
        assert_eq!(ratio(&partial, i + 1), 1.);
        assert!((ratio(&partial, i) - 2_f32.sqrt()).abs() < 1e-3);
    }

    #[test]
    fn months_begin_at_midnight_utc() {
        for (time, expected) in [
            (0., 1),
            (-1., 12),
            (1709164800000., 2), // 29 February 2024
            (1709251200000., 3),
            (1788220799999., 8), // the last moment of August 2026
            (1788220800000., 9),
            (1798761599999., 12),
            (1798761600000., 1),
        ] {
            assert_eq!(month(time), expected, "{time}");
        }
    }

    // GloTEC and the ionosondes carry separate times, and neither needs to match the map's.
    #[test]
    fn assimilation_compares_each_source_with_the_model_at_its_own_time() {
        let hours = 3600e3;
        let engine = |time| Engine::new(50., 10., time, 120., 0., &[]);
        // Midday, then midnight at the start of September and of January.
        for time in [1797768000000., 1788220800000., 1798761600000.] {
            let (f2, observed) = (time - 5. * hours, time - 0.5 * hours);
            // Readings that agree with the model at their own times change nothing now.
            let then = engine(f2).layers();
            let fo: Vec<f32> = (0..37 * 72)
                .map(|i| then[2 * (i / 72 * 73 + i % 72)])
                .collect();
            let cover = vec![1.; fo.len()];
            let i = 2 * (15 * 73 + 31);
            let seen = engine(observed).layers();
            let region = [-15., -25., seen[i] as f64, seen[i + 1] as f64];
            let base = engine(time).layers();
            let error = |f2, observed, fo: &[f32], region: &[f64]| {
                let mut now = engine(time);
                now.assimilate(1., f2, fo, &cover, observed, region);
                let ratios = now.layers().into_iter().zip(&base).map(|(a, b)| a / b);
                ratios.fold(0_f32, |most, ratio| most.max((ratio - 1.).abs()))
            };
            assert!(error(f2, observed, &fo, &[]) < 1e-3, "GloTEC, {time}");
            assert!(error(f2, observed, &[], &region) < 1e-3, "region, {time}");
            assert!(error(f2, observed, &fo, &region) < 1e-3, "both, {time}");
            // The same readings at the wrong time do change it.
            assert!(error(time, time, &fo, &region) > 0.1);
        }
    }
}
