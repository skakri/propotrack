use crate::geo::{Point, R, Ray};

const HEIGHT: f64 = 110.;

// Ratio of oblique to vertical frequency for a specular reflection on a spherical shell.
fn secant(distance: f64) -> f64 {
    let (s, c) = (distance / (2. * R)).sin_cos();
    (R * s).hypot(HEIGHT + R * (1. - c)) / (HEIGHT + R * (1. - c))
}

pub fn max_hop() -> f64 {
    2. * R * (R / (R + HEIGHT)).acos()
}

pub fn estimate(path: &Ray, regions: &[f64]) -> Option<f64> {
    if path.distance <= 0. || path.distance > max_hop() {
        return None;
    }
    let midpoint = path.at(0.5);
    regions
        .chunks_exact(3)
        .filter_map(|cell| {
            let region = Point {
                lat: cell[0],
                lon: cell[1],
            };
            let distance = midpoint.zenith(region).to_radians() * R;
            (distance <= 200. && cell[2] > 0.).then_some((distance, cell[2]))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, muf)| muf * secant(path.distance) / secant(2000.))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geo::Home;
    #[test]
    fn path_needs_a_nearby_midpoint_and_visible_shell() {
        let home = Point { lat: 0., lon: 170. };
        let home = Home::new(home, home);
        let path = home.ray(2000., 0.);
        assert!((secant(2000.) - 5.3822).abs() < 0.0001);
        assert_eq!(estimate(&path, &[0., -180., 22., 0., 179., 16.]), Some(16.));
        assert_eq!(estimate(&path, &[0., 170., 16.]), None);
        assert_eq!(estimate(&home.ray(2500., 0.), &[0., -180., 22.]), None);
        assert!(estimate(&home.ray(1000., 0.), &[0., 174., 22.]).unwrap() < 22.);
    }
}
