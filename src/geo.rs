pub const R: f64 = 6371.393;
pub const RIM: f64 = std::f64::consts::PI * R;
#[derive(Clone, Copy)]
pub struct Point {
    pub lat: f64,
    pub lon: f64,
}

fn wrap(lon: f64) -> f64 {
    (lon + 180.).rem_euclid(360.) - 180.
}

impl Point {
    pub fn zenith(self, sun: Self) -> f64 {
        let (s, c) = self.lat.to_radians().sin_cos();
        let (a, b) = sun.lat.to_radians().sin_cos();
        (s * a + c * b * (self.lon - sun.lon).to_radians().cos())
            .clamp(-1., 1.)
            .acos()
            .to_degrees()
    }

    pub fn sun(ms: f64) -> Self {
        let n = ms / 86400000. - 10957.5;
        let anomaly = (357.528 + 0.9856003 * n).to_radians();
        let (s, c) =
            (280.460 + 0.9856474 * n + 1.915 * anomaly.sin() + 0.020 * (2. * anomaly).sin())
                .to_radians()
                .sin_cos();
        let (a, b) = (23.439 - 0.0000004 * n).to_radians().sin_cos();
        Self {
            lat: (a * s).asin().to_degrees(),
            lon: wrap((b * s).atan2(c).to_degrees() - 280.46061837 - 360.98564736629 * n),
        }
    }

    pub fn ray(self, x: f64, y: f64) -> Ray {
        let (s, c) = self.lat.to_radians().sin_cos();
        let distance = x.hypot(y);
        let (east, north) = x.atan2(y).sin_cos();
        Ray {
            distance,
            s,
            c,
            east,
            north,
            lon: self.lon,
        }
    }
}

pub struct Ray {
    pub distance: f64,
    s: f64,
    c: f64,
    east: f64,
    north: f64,
    lon: f64,
}

impl Ray {
    pub fn at(&self, f: f64) -> Point {
        let (s, c) = (self.distance * f / R).sin_cos();
        Point {
            lat: (self.s * c + self.c * s * self.north)
                .clamp(-1., 1.)
                .asin()
                .to_degrees(),
            lon: wrap(
                self.lon
                    + (self.east * s)
                        .atan2(self.c * c - self.s * s * self.north)
                        .to_degrees(),
            ),
        }
    }
}
