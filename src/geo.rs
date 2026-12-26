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

// For longitudes at most one turn away: no slow remainder.
fn near(lon: f64) -> f64 {
    if lon >= 180. {
        lon - 360.
    } else if lon < -180. {
        lon + 360.
    } else {
        lon
    }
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

    pub fn unit(self) -> [f64; 3] {
        let (s, c) = self.lat.to_radians().sin_cos();
        let (a, b) = self.lon.to_radians().sin_cos();
        [c * b, c * a, s]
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
}

/// The station with everything that every ray from it shares.
pub struct Home {
    s: f64,
    c: f64,
    lon: f64,
    // The Sun's direction in the local up, north and east axes.
    up: f64,
    north: f64,
    east: f64,
}

impl Home {
    pub fn new(p: Point, sun: Point) -> Self {
        let (s, c) = p.lat.to_radians().sin_cos();
        let (a, b) = sun.lat.to_radians().sin_cos();
        let (sin, cos) = (p.lon - sun.lon).to_radians().sin_cos();
        Self {
            s,
            c,
            lon: p.lon,
            up: s * a + c * b * cos,
            north: c * a - s * b * cos,
            east: -b * sin,
        }
    }

    pub fn ray(&self, x: f64, y: f64) -> Ray {
        let distance = (x * x + y * y).sqrt();
        let (east, north) = if distance > 0. {
            (x / distance, y / distance)
        } else {
            (0., 1.)
        };
        Ray {
            distance,
            s: self.s,
            c: self.c,
            east,
            north,
            lon: self.lon,
            up: self.up,
            along: north * self.north + east * self.east,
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
    up: f64,
    along: f64,
}

/// Sine and cosine of an angle along the path.
pub type Turn = (f64, f64);

pub fn add((s, c): Turn, (a, b): Turn) -> Turn {
    (s * b + c * a, c * b - s * a)
}

impl Ray {
    // The nearest path within the data for the chance of being heard. See chance.ts.
    pub fn clamped(&self) -> Self {
        Self {
            distance: self.distance.clamp(200.01, 0.999 * RIM),
            ..*self
        }
    }

    pub fn turn(&self, f: f64) -> Turn {
        (self.distance * f / R).sin_cos()
    }

    pub fn at(&self, f: f64) -> Point {
        self.point(self.turn(f))
    }

    /// Cosine of the solar zenith angle.
    pub fn sunlight(&self, (s, c): Turn) -> f64 {
        self.up * c + self.along * s
    }

    pub fn point(&self, (s, c): Turn) -> Point {
        Point {
            lat: (self.s * c + self.c * s * self.north)
                .clamp(-1., 1.)
                .asin()
                .to_degrees(),
            lon: near(
                self.lon
                    + (self.east * s)
                        .atan2(self.c * c - self.s * s * self.north)
                        .to_degrees(),
            ),
        }
    }
}
