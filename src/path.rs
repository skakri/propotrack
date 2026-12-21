use crate::{
    geo::{Point, R, Ray},
    ion::{self, Ion},
};
use std::f64::consts::FRAC_PI_2;

pub struct Model {
    pub ion: Ion,
    pub sun: Point,
    pub kp: f64,
    pub drap: Vec<f32>,
}

#[derive(Default, Debug)]
pub struct Mode {
    pub support: f64,
    pub muf: f64,
    pub loss: f64,
    pub hops: usize,
}

fn ramp(x: f64, min: f64, max: f64) -> f64 {
    let t = ((x - min) / (max - min)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// P.533 equations 9 and 10
fn probability(ratio: f64, [lower, upper]: [f64; 2]) -> f64 {
    let width = if ratio < 1. { 1. - lower } else { upper - 1. };
    let tail = 0.8 / (1. + (ratio - 1.).abs() / width);
    (if ratio <= 1. { 1.3 - tail } else { tail - 0.3 }).clamp(0., 1.)
}

// P.1239 E-layer critical frequency including decay after sunset.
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

fn max_hop([fo, m]: [f64; 2], e: f64) -> f64 {
    let x = (fo / e).max(2.);
    let b = m - 0.124 + (m * m - 4.) * (0.0215 + 0.005 * (7.854 / x - 1.9635).sin());
    let z = 1. / (x * x);
    let factor = 12610. + z * (2140. + z * (-49720. + z * 688900.));
    (4780. + factor * (1. / b - 0.303)).min(4000.)
}

fn hop_muf([fo, m]: [f64; 2], hop: f64) -> f64 {
    // Equivalent reflection height calibrated to M(3000)F2.
    let (s, c) = (1500. / R).sin_cos();
    let height = (R * (c + s / (m * m - 1.).sqrt() - 1.)).max(100.);
    let (s, c) = (hop / (2. * R)).sin_cos();
    let sin_i = (R * s / (R * s).hypot(height + R * (1. - c))).min(0.999999);
    fo / (1. - sin_i * sin_i).sqrt()
}

impl Model {
    fn vertical(&self, p: Point, mhz: f64, quiet: f64) -> f64 {
        let chi = p.zenith(self.sun);
        let daylight = if chi >= 102. {
            0.
        } else {
            quiet * (0.881 * chi).to_radians().cos().powf(1.3)
        };
        // NOAA D-RAP centres run north to south in 2° steps and west to east in 4° steps.
        let row = (((89. - p.lat) / 2.).round() as usize).min(89);
        let col = (((p.lon + 178.) / 4.).round() as usize).min(89);
        let flare = self.drap.get(row * 90 + col).copied().unwrap_or_default() as f64 / mhz;
        daylight + flare * flare.sqrt()
    }

    fn absorption(&self, ray: &Ray, mhz: f64, n: usize, hop: f64) -> f64 {
        let quiet = 677.2 * (1. + 0.0037 * self.ion.r12) / ((mhz + 1.2).powf(1.98) + 10.2);
        let (s, c) = (hop / (2. * R)).sin_cos();
        let elevation = (c - R / (R + 300.)).atan2(s);
        let incidence = (R * elevation.cos() / (R + 90.)).asin();
        let offset = R * (FRAC_PI_2 - elevation - incidence) / hop;
        let crossing = |t: f64| self.vertical(ray.at(t / n as f64), mhz, quiet);
        let mut loss = 2. * (n - 1) as f64;
        for i in 0..n {
            loss += 0.5 / incidence.cos()
                * (crossing(i as f64 + offset) + crossing(i as f64 + 1. - offset));
        }
        loss
    }

    pub fn best(&self, ray: &Ray, mhz: f64) -> Mode {
        let mid = ray.at(0.5);
        let ssn = self.ion.r12.min(160.);
        let flux = 63.7 + 0.728 * ssn + 0.00089 * ssn * ssn;
        let limit = max_hop(self.ion.layer(mid), fo_e(mid, self.sun, flux));
        let first = ((ray.distance / limit).ceil() as usize).max(1);
        let deciles = self.ion.deciles(mid);
        let disturbance = ramp(self.kp, 4., 9.);
        let mut best = Mode::default();
        'modes: for n in first..=8 {
            let hop = ray.distance.max(50.) / n as f64;
            let mut muf = f64::INFINITY;
            let mut exposure: f64 = 0.;
            for i in 0..n {
                let p = ray.at((i as f64 + 0.5) / n as f64);
                muf = muf.min(hop_muf(self.ion.layer(p), hop));
                // More reflections can only lower this upper bound.
                if best.hops != 0 && probability(mhz / muf, deciles) <= best.support {
                    continue 'modes;
                }
                if disturbance > 0. {
                    exposure = exposure.max(ramp(ion::magnetic(p).abs(), 45., 70.));
                }
            }
            let loss = self.absorption(ray, mhz, n, hop);
            if best.hops != 0 && loss >= 45. {
                continue;
            }
            let storm = 1. - disturbance * (0.10 + 0.40 * exposure);
            let support = probability(mhz / muf, deciles) * (1. - ramp(loss, 30., 45.)) * storm;
            if best.hops == 0 || support > best.support {
                best = Mode {
                    support,
                    muf,
                    loss,
                    hops: n,
                };
            }
            if support >= 1. {
                break;
            }
        }
        best
    }
}
