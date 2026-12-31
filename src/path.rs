use crate::{
    geo::{Point, R, Ray, Turn, add},
    ion::{self, Ion},
};
use std::f64::consts::FRAC_PI_2;

pub struct Model {
    pub ion: Ion,
    pub sun: Point,
    pub kp: f64,
    pub drap: Vec<f32>,
    pub flares: bool,
    pub light: &'static [f64],
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Mode {
    pub support: f64,
    pub muf: f64,
    pub loss: f64,
    /// What flares add to the loss of this mode, whether or not `loss` includes it.
    pub flare: f64,
    pub hops: usize,
    /// How strongly a geomagnetic storm reaches the path at high latitudes, from 0 to 1.
    pub storm: f64,
}

// Solar absorption factor cos(0.881 chi)^1.3 by the cosine of the zenith angle, from 102 degrees up.
// Cubic interpolation stays close to the formula.
const CELLS: usize = 2048;
const STEP: f64 = (1. - DARK) / CELLS as f64;

pub fn table() -> &'static [f64] {
    static TABLE: std::sync::OnceLock<Vec<f64>> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        // One extra node on each side. Past the subsolar point the curve continues smoothly.
        let node = |i: usize| {
            let x = DARK + (i as f64 - 1.) * STEP;
            if x <= 1. {
                (0.881 * x.acos()).cos().max(0.).powf(1.3)
            } else {
                (0.881 * x.acosh()).cosh().powf(1.3)
            }
        };
        (0..CELLS + 3).map(node).collect()
    })
}

fn daylight(table: &[f64], cos: f64) -> f64 {
    // The curve is too steep for the table between 97 and 102 degrees.
    if cos < -0.12 {
        return (0.881 * cos.acos()).cos().powf(1.3);
    }
    let x = (cos - DARK) / STEP;
    let i = (x as usize).min(CELLS - 1);
    let t = x - i as f64;
    let &[a, b, c, d] = &table[i..i + 4] else {
        return 0.;
    };
    // Lagrange cubic through four nodes.
    let (u, v, w) = (t + 1., t - 1., t - 2.);
    -a * t * v * w / 6. + b * u * v * w / 2. - c * u * t * w / 2. + d * u * t * v / 6.
}

// Loss in dB at which a mode counts as closed. Support falls from 30 dB on. Both limits are this
// project's own.
const CLOSED: f64 = 45.;

fn ramp(x: f64, min: f64, max: f64) -> f64 {
    let t = ((x - min) / (max - min)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// P.533-14 equations 9 and 10.
fn probability(ratio: f64, [lower, upper]: [f64; 2]) -> f64 {
    let width = if ratio < 1. { 1. - lower } else { upper - 1. };
    let tail = 0.8 / (1. + (ratio - 1.).abs() / width);
    (if ratio <= 1. { 1.3 - tail } else { tail - 0.3 }).clamp(0., 1.)
}

// P.1239-3 equations 12 to 18: E-layer critical frequency in MHz, including decay after sunset.
fn fo_e(p: Point, sun: Point, flux: f64) -> f64 {
    let phi = p.lat.to_radians();
    let decl = sun.lat.to_radians();
    let cos = phi.cos();
    let (m, latitude) = if p.lat.abs() < 32. {
        (-1.93 + 1.92 * cos, 23. + 116. * cos)
    } else {
        (0.11 - 0.49 * cos, 92. + 35. * cos)
    };
    let power = if p.lat.abs() <= 12. { 1.31 } else { 1.2 };
    let chi = p.zenith(sun);
    let light = if chi < 90. {
        let correction = if chi <= 73. {
            0.
        } else {
            6.27e-13 * (chi - 50.).powi(8)
        };
        (chi - correction).to_radians().cos().powf(power)
    } else {
        let mut decay = 0.28 * (90. - chi);
        let sunset = -phi.tan() * decl.tan();
        if sunset.abs() <= 1. {
            let hours = (p.lon - sun.lon - sunset.acos().to_degrees()).rem_euclid(360.) / 15.;
            decay = decay.max(-1.4 * hours);
        }
        0.072_f64.powf(power) * decay.exp()
    };
    let seasonal = (phi - decl).abs().min(80_f64.to_radians()).cos().powf(m);
    ((1. + 0.0094 * (flux - 66.)) * seasonal * latitude * light)
        .max(0.004 * (1. + 0.021 * flux).powi(2))
        .powf(0.25)
}

// P.533-14 equations 5 and 6: longest hop in km from foF2 and foE in MHz and M(3000)F2.
fn max_hop([fo, m]: [f64; 2], e: f64) -> f64 {
    let x = (fo / e).max(2.);
    let b = m - 0.124 + (m * m - 4.) * (0.0215 + 0.005 * (7.854 / x - 1.9635).sin());
    let z = 1. / (x * x);
    let factor = 12610. + z * (2140. + z * (-49720. + z * 688900.));
    (4780. + factor * (1. / b - 0.303)).min(4000.)
}

// MUF in MHz of one hop with half-angle sine and cosine s and c. A mirror at the height that gives
// M(3000)F2 at 3000 km stands in for P.533-14 equation 3, without its gyrofrequency term.
fn hop_muf([fo, m]: [f64; 2], (s, c): Turn) -> f64 {
    // Equivalent reflection height calibrated to M(3000)F2: sine and cosine of 1500 km / R.
    const S: f64 = 0.23325854232671395;
    const C: f64 = 0.9724147532980033;
    let height = R * (C + S / (m * m - 1.).sqrt() - 1.);
    let rise = height + R * (1. - c);
    let tan = R * s / rise;
    fo * (1. + tan * tan).sqrt()
}

// Zenith angle limit of 102 degrees, as a cosine.
const DARK: f64 = -0.20791169081775934;

impl Model {
    fn flare(&self, p: Point, mhz: f64) -> f64 {
        // NOAA D-RAP centres run north to south in 2° steps and west to east in 4° steps.
        let row = (((89. - p.lat) / 2.).round() as usize).min(89);
        let col = (((p.lon + 178.) / 4.).round() as usize).min(89);
        let flare = self.drap.get(row * 90 + col).copied().unwrap_or_default() as f64 / mhz;
        flare * flare.sqrt()
    }

    // Loss of a vertical crossing with flares and without them.
    fn vertical(&self, ray: &Ray, turn: Turn, mhz: f64, quiet: f64) -> [f64; 2] {
        let cos = ray.sunlight(turn);
        let mut loss = 0.;
        if cos > DARK {
            loss = quiet * daylight(self.light, cos);
        }
        if self.flares {
            return [loss + self.flare(ray.point(turn), mhz), loss];
        }
        [loss; 2]
    }

    // P.533-14 geometry: reflection at 300 km, absorption at 90 km and 2 dB for each ground bounce.
    // Loss only grows along the path, so a sum above `limit` can stop early.
    fn absorption(
        &self,
        ray: &Ray,
        mhz: f64,
        quiet: f64,
        n: usize,
        (s, c): Turn,
        limit: f64,
    ) -> [f64; 2] {
        let hop = ray.distance.max(50.) / n as f64;
        let elevation = (c - R / (R + 300.)).atan2(s);
        let sin = R * elevation.cos() / (R + 90.);
        let incidence = sin.asin();
        let offset = R * (FRAC_PI_2 - elevation - incidence) / hop;
        let secant = 0.5 / (1. - sin * sin).sqrt();
        let step = ray.turn(1. / n as f64);
        let mut up = ray.turn(offset / n as f64);
        let mut down = ray.turn((1. - offset) / n as f64);
        let mut loss = [2. * (n - 1) as f64; 2];
        for _ in 0..n {
            let near = self.vertical(ray, up, mhz, quiet);
            let far = self.vertical(ray, down, mhz, quiet);
            for i in 0..2 {
                loss[i] += secant * (near[i] + far[i]);
            }
            // Flares only add to it.
            if loss[1] >= limit {
                break;
            }
            up = add(up, step);
            down = add(down, step);
        }
        loss
    }

    /// The strongest mode with flares and the strongest one without them.
    pub fn best(&self, ray: &Ray, mhz: f64) -> [Mode; 2] {
        // Loss in dB of a vertical round trip with the Sun overhead. The frequency dependence is that of
        // IONCAP and VOACAP, not of P.533, with 1.2 MHz in place of the local gyrofrequency.
        let quiet = 677.2 * (1. + 0.0037 * self.ion.r12) / ((mhz + 1.2).powf(1.98) + 10.2);
        let middle = ray.turn(0.5);
        let mid = ray.point(middle);
        let layer = self.ion.layer(mid);
        let ssn = self.ion.r12.min(160.);
        // Not the inverse of the flux formula in ion.rs, which starts at 63.75.
        let flux = 63.7 + 0.728 * ssn + 0.00089 * ssn * ssn;
        let longest = max_hop(layer, fo_e(mid, self.sun, flux));
        let first = ((ray.distance / longest).ceil() as usize).max(1);
        let deciles = self.ion.deciles(mid);
        let disturbance = ramp(self.kp, 4., 9.);
        let mut best = [Mode::default(); 2];
        'modes: for n in first..=8 {
            let hop = ray.distance.max(50.) / n as f64;
            let mut muf = f64::INFINITY;
            let mut exposure: f64 = 0.;
            let half = (hop / (2. * R)).sin_cos();
            let step = ray.turn(1. / n as f64);
            let mut turn = ray.turn(0.5 / n as f64);
            for i in 0..n {
                let (p, layer) = if 2 * i + 1 == n {
                    (mid, layer)
                } else {
                    let p = ray.point(turn);
                    (p, self.ion.layer(p))
                };
                turn = add(turn, step);
                muf = muf.min(hop_muf(layer, half));
                // More reflections can only lower this upper bound.
                let bound = probability(mhz / muf, deciles);
                if best.iter().all(|b| b.hops != 0 && bound <= b.support) {
                    continue 'modes;
                }
                // Modified dip, not geomagnetic latitude.
                if disturbance > 0. {
                    exposure = exposure.max(ramp(ion::modip(p).abs(), 45., 70.));
                }
            }
            let chance = probability(mhz / muf, deciles);
            // The first mode is always reported, so it needs its full loss.
            let limit = if best[0].hops == 0 {
                f64::INFINITY
            } else {
                CLOSED
            };
            let losses = self.absorption(ray, mhz, quiet, n, half, limit);
            let storm = 1. - disturbance * (0.10 + 0.40 * exposure);
            for (best, loss) in best.iter_mut().zip(losses) {
                let support = chance * (1. - ramp(loss, 30., CLOSED)) * storm;
                if best.hops == 0 || support > best.support {
                    *best = Mode {
                        support,
                        muf,
                        loss,
                        flare: losses[0] - losses[1],
                        hops: n,
                        storm: disturbance * exposure,
                    };
                }
            }
            if best.iter().all(|b| b.support >= 1.) {
                break;
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // Worked out separately from P.1239-3. Only the longest hop needs foE, so no map shows a slip.
    #[test]
    fn fo_e_follows_p1239() {
        for (lat, lon, sun, sun_lon, flux, expected) in [
            (12., 20., 10., 0., 120., 3.71300852726794),
            (13., 20., 10., 0., 120., 3.715611514270894),
            (31., 0., -20., 30., 90., 2.975127998636859),
            (33., 0., -20., 30., 90., 2.94034224551078),
            // Low sun, the hours after sunset, polar night.
            (57., 60., -10., 0., 200., 2.2779883918875914),
            (40., 120., 15., 0., 100., 1.0877289386271507),
            (80., 0., -23., 180., 70., 0.3952423514912312),
        ] {
            let sun = Point {
                lat: sun,
                lon: sun_lon,
            };
            let got = fo_e(Point { lat, lon }, sun, flux);
            assert!((got - expected).abs() < 1e-9, "{lat} {lon}: {got}");
        }
    }
}
