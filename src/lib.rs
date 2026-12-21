mod es;
mod geo;
mod ion;
mod path;
use crate::{
    geo::{Point, RIM},
    ion::Ion,
    path::Model,
};
use wasm_bindgen::prelude::*;

fn hour(time: f64) -> f64 {
    (time / 60000.).floor().rem_euclid(1440.) / 60.
}

#[wasm_bindgen]
pub struct Engine {
    model: Model,
    home: Point,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new(
        lat: f64,
        lon: f64,
        month: usize,
        time: f64,
        flux: f64,
        kp: f64,
        drap: &[f32],
    ) -> Self {
        Self {
            home: Point { lat, lon },
            model: Model {
                ion: Ion::new(month.clamp(1, 12), hour(time), flux),
                sun: Point::sun(time),
                kp,
                drap: drap.to_vec(),
            },
        }
    }

    // Pull foF2 towards a measured grid valid at `time`. Call before reading layers().
    pub fn assimilate(&mut self, weight: f64, time: f64, fo: &[f32], cover: &[f32]) {
        let ion = &mut self.model.ion;
        if let Some(correction) = ion.at(hour(time)).correction(fo, cover) {
            ion.apply(&correction, weight);
        }
    }

    // The GPU receives the same model tables as the double-precision evaluator.
    pub fn layers(&self) -> Vec<f32> {
        self.model.ion.layers().to_vec()
    }

    pub fn magnetic_grid() -> Vec<f32> {
        Ion::magnetic_grid()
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
        es::estimate(&self.home.ray(x, y), regions)
    }

    pub fn inspect(&self, x: f64, y: f64, mhz: f64) -> Vec<f64> {
        let ray = self.home.ray(x, y);
        let p = ray.at(1.);
        let m = self.model.best(&ray, mhz);
        vec![p.lat, p.lon, m.support, m.muf, m.loss, m.hops as f64]
    }

    // RGBA channels carry support, night, aurora and coverage for Canvas compositing.
    pub fn rows(
        &self,
        mhz: f64,
        size: usize,
        start: usize,
        end: usize,
        aurora: &[u8],
        window: &[f64],
    ) -> Vec<u8> {
        // Render arbitrary rectangles in the same projection as the global preview.
        let (left, top, width, height, rows) = match window {
            &[x, y, w, h, count] => (x, y, w, h, count),
            _ => (-1., -1., 2., 2., size as f64),
        };
        let mut pixels = Vec::new();
        for row in start..end {
            let y = top + (row as f64 + 0.5) * height / rows;
            for col in 0..size {
                let x = left + (col as f64 + 0.5) * width / size as f64;
                let ray = self.home.ray(x * RIM, -y * RIM);
                if ray.distance > RIM {
                    pixels.extend([0; 4]);
                    continue;
                }
                let p = ray.at(1.);
                let night = ((p.zenith(self.model.sun) - 85.) / 20.).clamp(0., 1.);
                let index = (p.lon.round().rem_euclid(360.) as usize) * 181
                    + (p.lat.round() + 90.) as usize;
                let activity = aurora.get(index).copied().unwrap_or_default();
                let score = self.model.best(&ray, mhz).support;
                pixels.extend([
                    (score * 255.).round() as u8,
                    (night * 255.) as u8,
                    activity,
                    255,
                ]);
            }
        }
        pixels
    }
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
                    v[0] as usize,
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
    fn assimilation_follows_coverage_and_weight() {
        let time = 1797768000000.;
        let engine = || Engine::new(50., 10., 12, time, 100., 0., &[]);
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
            engine.assimilate(weight, time, &fo, &cover);
            let i = 2 * (lat * 73 + lon);
            engine.layers()[i] / base[i]
        };
        assert!((ratio(1., 28, 72) - 2.).abs() < 1e-3);
        assert!((ratio(0.5, 28, 0) - 2_f32.sqrt()).abs() < 1e-3);
        assert_eq!(ratio(1., 8, 40), 1.);
        // Malformed grids leave the model alone.
        let mut unchanged = engine();
        unchanged.assimilate(1., time, &fo[1..], &cover);
        assert_eq!(unchanged.layers(), base);
    }
}
