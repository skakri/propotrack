//! Monthly CCIR median maps. Collapse the UTC Fourier dimension once per frame.
use crate::geo::{Point, R};
const CCIR: &[u8] = include_bytes!("../data/ccir.bin");
const MODIP: &[u8] = include_bytes!("../data/modip.bin");
const DECILES: &[u8] = include_bytes!("../data/p1239.bin");
const F_SIZE: usize = 76 * 13;
const M_SIZE: usize = 49 * 9;
const NODES: usize = 37 * 73;
// Distance in km over which one ionosonde region informs its surroundings. Leaving out one
// station at a time gave similar errors for 1000 to 2500 km.
const REACH: f64 = 1500.;

fn float(bytes: &[u8], i: usize) -> f64 {
    f32::from_be_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap()).into()
}

fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

fn interpolate(p: Point, rows: usize, cols: usize, get: impl Fn(usize) -> f64) -> f64 {
    let r = ((p.lat + 90.) * (rows - 1) as f64 / 180.).clamp(0., rows as f64 - 1.000001);
    let mut turn = p.lon + 180.;
    if !(0. ..360.).contains(&turn) {
        turn = turn.rem_euclid(360.);
    }
    let c = turn * (cols - 1) as f64 / 360.;
    let (y, x) = (r as usize, c as usize);
    let i = y * cols + x;
    let row = |i| mix(get(i), get(i + 1), c - x as f64);
    mix(row(i), row(i + cols), r - y as f64)
}

/// Modified dip in degrees, P.1239 equation 4. The field is that of 2027, not of 1960 as P.1239 asks:
/// it fits the foF2 of GloTEC better, most of all over South America.
pub fn modip(p: Point) -> f64 {
    interpolate(p, 91, 91, |i| float(&MODIP[13..], i))
}

fn coefficients(bytes: &[u8], rows: usize, terms: usize, hour: f64, index: f64) -> Vec<f64> {
    let angle = (15. * hour - 180.).to_radians();
    let at = |i| {
        mix(
            float(bytes, i),
            float(bytes, i + rows * terms),
            index / 100.,
        )
    };
    (0..rows)
        .map(|row| {
            let i = row * terms;
            let mut value = at(i);
            for k in 1..=terms / 2 {
                let (s, c) = (angle * k as f64).sin_cos();
                value += s * at(i + 2 * k - 1) + c * at(i + 2 * k);
            }
            value
        })
        .collect()
}

// IRI GAMMA1 geographic functions ordered by longitude harmonic.
// `waves` holds the sine and cosine of each longitude harmonic.
fn gamma(coef: &[f64], orders: &[usize], waves: &[(f64, f64); 9], cos: f64, sin: f64) -> f64 {
    let mut powers = [1.; 13];
    for i in 1..powers.len() {
        powers[i] = powers[i - 1] * sin;
    }
    let mut i = orders[0] + 1;
    let mut sum: f64 = coef[..i].iter().zip(powers).map(|(a, b)| a * b).sum();
    let mut weight = cos;
    for (k, &order) in orders.iter().enumerate().skip(1) {
        let (s, c) = waves[k];
        for power in &powers[..=order] {
            sum += (coef[i] * c + coef[i + 1] * s) * power * weight;
            i += 2;
        }
        weight *= cos;
    }
    sum
}

pub struct Ion {
    month: usize,
    pub hour: f64,
    pub r12: f64,
    flux: f64,
    grid: Vec<[f32; 2]>,
}

fn log_ratio(measured: f64, modelled: f64) -> f64 {
    (measured / modelled).clamp(0.4, 2.5).ln()
}

fn node(i: usize) -> Point {
    Point {
        lat: (i / 73 * 5) as f64 - 90.,
        lon: (i % 73 * 5) as f64 - 180.,
    }
}

/// Logarithm of measured over modelled foF2 and M(3000)F2 at each grid node. Ratios vary slowly with
/// time, so a correction derived at one instant can be applied at another.
pub type Correction = Vec<[f64; 2]>;

impl Ion {
    pub fn new(month: usize, hour: f64, flux: f64) -> Self {
        // Not the flux formula of the E layer in path.rs, which starts at 63.7.
        let r12 =
            (((0.728_f64.powi(2) + 0.00356 * (flux - 63.75)).sqrt() - 0.728) / 0.00178).max(0.);
        // IG12 from R12 as in IRI. It levels off by itself, so foF2 is not held at an R12 of 160 like
        // in P.1239-3 and P.533-14.
        let ig = -11.5634 + 1.5332 * r12 - 0.0031 * r12 * r12;
        let bytes = &CCIR[5 + (month - 1) * 8 * (F_SIZE + M_SIZE)..];
        let f = coefficients(bytes, 76, 13, hour, ig);
        // P.1239-3 section 3.1 holds M(3000)F2 at its value for an R12 of 160.
        let m = coefficients(&bytes[8 * F_SIZE..], 49, 9, hour, r12.min(160.));
        let waves: Vec<[(f64, f64); 9]> = (0..73)
            .map(|i| std::array::from_fn(|k| (node(i).lon * k as f64).to_radians().sin_cos()))
            .collect();
        let grid = (0..NODES)
            .map(|i| {
                let p = node(i);
                let modip = modip(p).to_radians().sin();
                let (p, w) = (p.lat.to_radians().cos(), &waves[i % 73]);
                [
                    gamma(&f, &[11, 11, 8, 4, 1, 0, 0, 0, 0], w, p, modip).max(0.5) as f32,
                    gamma(&m, &[6, 7, 5, 2, 1, 0, 0], w, p, modip).clamp(1.5, 4.5) as f32,
                ]
            })
            .collect();
        Self {
            month,
            hour,
            r12,
            flux,
            grid,
        }
    }

    pub fn at(&self, month: usize, hour: f64) -> Self {
        Self::new(month, hour, self.flux)
    }

    /// Compare measured foF2 (MHz, 72 columns without the repeated antimeridian) with this
    /// model. Coverage from 0 to 1 fades the correction where the source had no data.
    pub fn correction(&self, fo: &[f32], cover: &[f32]) -> Correction {
        let mut correction = vec![[0.; 2]; NODES];
        if fo.len() == 37 * 72 && cover.len() == fo.len() {
            for (i, log) in correction.iter_mut().enumerate() {
                let k = i / 73 * 72 + i % 73 % 72;
                log[0] = f64::from(cover[k]) * log_ratio(fo[k].into(), self.grid[i][0].into());
            }
        }
        correction
    }

    /// Spread the remaining error at each region (latitude, longitude, foF2, M or 0) over its
    /// surroundings. The model counts as one observation, so distant nodes keep their values.
    pub fn refine(&self, correction: &mut Correction, regions: &[f64]) {
        let errors: Vec<_> = regions
            .chunks_exact(4)
            .map(|r| {
                let p = Point {
                    lat: r[0],
                    lon: r[1],
                };
                let model = self.layer(p);
                let error = [0, 1].map(|j| (r[2 + j] > 0.).then(|| log_ratio(r[2 + j], model[j])));
                (p.unit(), error)
            })
            .collect();
        for (i, log) in correction.iter_mut().enumerate() {
            let here = node(i).unit();
            let mut sum = [0.; 2];
            let mut weights = [1.; 2];
            for (p, error) in &errors {
                let cos = here[0] * p[0] + here[1] * p[1] + here[2] * p[2];
                // Weights beyond 9000 km are below 1e-15.
                if cos < 0.157 {
                    continue;
                }
                let distance = cos.min(1.).acos() * R;
                let weight = (-(distance / REACH).powi(2)).exp();
                for j in 0..2 {
                    if let Some(error) = error[j] {
                        sum[j] += weight * error;
                        weights[j] += weight;
                    }
                }
            }
            for j in 0..2 {
                log[j] += sum[j] / weights[j];
            }
        }
    }

    pub fn apply(&mut self, correction: &Correction, weight: f64) {
        for (node, log) in self.grid.iter_mut().zip(correction) {
            let scaled = |j: usize| node[j] * (weight * log[j]).exp() as f32;
            *node = [scaled(0).max(0.5), scaled(1).clamp(1.5, 4.5)];
        }
    }

    pub fn layer(&self, p: Point) -> [f64; 2] {
        let grid: &[[f32; 2]; NODES] = self.grid[..].try_into().unwrap();
        [0, 1].map(|j| interpolate(p, 37, 73, |i| grid[i][j].into()))
    }

    pub fn layers(&self) -> &[f32] {
        self.grid.as_flattened()
    }

    pub fn modip_grid() -> Vec<f32> {
        (0..91 * 91)
            .map(|i| float(&MODIP[13..], i) as f32)
            .collect()
    }

    /// The two hemispheres for this month's season and activity level.
    pub fn factors(&self) -> Vec<f32> {
        [false, true]
            .into_iter()
            .flat_map(|south| {
                let start = self.factor_offset(south);
                DECILES[start..start + 19 * 48]
                    .iter()
                    .map(|&v| f32::from(v) / 100.)
            })
            .collect()
    }

    // P.1239 tables 2 and 3, interpolated in latitude and local solar time.
    pub fn deciles(&self, p: Point) -> [f64; 2] {
        let start = self.factor_offset(p.lat < 0.);
        let row = p.lat.abs() / 5.;
        let l = (row as usize).min(17);
        let hour = (self.hour + p.lon / 15.).rem_euclid(24.);
        [0, 1].map(|side| {
            let at = |r| {
                let value = |h: usize| DECILES[start + r * 48 + 2 * (h % 24) + side] as f64;
                mix(value(hour as usize), value(hour as usize + 1), hour.fract())
            };
            mix(at(l), at(l + 1), row - l as f64) / 100.
        })
    }

    fn factor_offset(&self, south: bool) -> usize {
        let season = match self.month {
            11 | 12 | 1 | 2 => 0,
            5..=8 => 2,
            _ => 1,
        };
        let season = if south { 2 - season } else { season };
        let activity = usize::from(self.r12 >= 50.) + usize::from(self.r12 > 100.);
        (season * 3 + activity) * 19 * 48
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deciles_follow_the_local_season() {
        let at = |month, lat| Ion::new(month, 12., 120.).deciles(Point { lat, lon: 30. });
        assert_eq!(at(12, -50.), at(6, 50.));
        assert_eq!(at(6, -50.), at(12, 50.));
        assert_ne!(at(12, 50.), at(6, 50.));
    }
    #[test]
    fn m3000_stays_at_its_value_for_r12_of_160() {
        // R12 is 159.99 at a flux of 203.
        let [low, high] = [203., 300.].map(|flux| Ion::new(6, 12., flux));
        assert!(high.r12 > 230.);
        for ([_, a], [_, b]) in low.grid.iter().zip(&high.grid) {
            assert!((a - b).abs() < 1e-4, "{a} {b}");
        }
    }
}
