// One invocation per map cell. See src/path.rs for the f64 reference model.
struct Parameters {
    home: vec4f, // sin(lat), cos(lat), longitude in degrees, UTC hours
    sun: vec4f,  // declination in radians, longitude in degrees, R12, Kp
    view: vec4f, // left, top, width, height in units of map radius
    raster: vec4f, // columns, rows, MHz, quiet-day loss scale
    heard: vec4f, // loss, loss squared, flare loss, 0 support / 1 chance / 2 chance with flares
}
@group(0) @binding(0) var<uniform> p: Parameters;
const PI = 3.141592653589793;
const R = 6371.393;
const COLUMNS = 1024u; // as in chance.ts

struct Ray {
    bearing: vec2f,
    angle: f32,
}

fn wrap(x: f32, period: f32) -> f32 {
    return x - period * floor(x / period);
}

// Geographic points are stored as (longitude, latitude) in degrees.
fn at(ray: Ray, fraction: f32) -> vec2f {
    let a = ray.angle * fraction;
    let v = sin(a) * ray.bearing;
    let z = p.home.x * cos(a) + p.home.y * v.y;
    let x = p.home.y * cos(a) - p.home.x * v.y;
    let lon = p.home.z + degrees(atan2(v.x, x));
    // On the equator z can be -0, for which atan2 gives 180 degrees on some GPUs.
    let lat = degrees(atan(z / max(length(vec2f(v.x,x)), 1e-9)));
    return vec2f(wrap(lon + 180., 360.) - 180., lat);
}

fn layer(q: vec2f) -> vec2f {
    let grid = (q + vec2f(180., 90.)) / 5.;
    let base = clamp(floor(grid), vec2f(0.), vec2f(71., 35.));
    let f = grid - base;
    let i = u32(base.y) * 73u + u32(base.x);
    return mix(mix(readLayers(i), readLayers(i+1u), f.x),
               mix(readLayers(i+73u), readLayers(i+74u), f.x), f.y);
}

fn modip(q: vec2f) -> f32 {
    let grid = (q + vec2f(180., 90.)) / vec2f(4., 2.);
    let base = clamp(floor(grid), vec2f(0.), vec2f(89.));
    let f = grid - base;
    let i = u32(base.y) * 91u + u32(base.x);
    return mix(mix(readModip(i), readModip(i+1u), f.x),
               mix(readModip(i+91u), readModip(i+92u), f.x), f.y);
}

fn deciles(q: vec2f) -> vec2f {
    let h = wrap(p.home.w + q.x / 15., 24.);
    let row = abs(q.y) / 5.;
    let y = min(floor(row), 17.);
    let start = (select(0u, 19u, q.y < 0.) + u32(y)) * 24u;
    let i = start + u32(h) % 24u; // Rounding can make h exactly 24.
    let j = start + (u32(h) + 1u) % 24u;
    return mix(mix(readFactors(i), readFactors(j), fract(h)),
               mix(readFactors(i+24u), readFactors(j+24u), fract(h)), row - y);
}

fn probability(muf: f32, bounds: vec2f) -> f32 {
    let ratio = p.raster.z / muf;
    let width = select(bounds.y - 1., 1. - bounds.x, ratio < 1.);
    let tail = 0.8 / (1. + abs(ratio - 1.) / width);
    return saturate(select(tail - 0.3, 1.3 - tail, ratio <= 1.));
}

fn zenith(q: vec2f) -> f32 {
    let phi = radians(q.y);
    let dotSun = sin(phi) * sin(p.sun.x) + cos(phi) * cos(p.sun.x) * cos(radians(q.x - p.sun.y));
    return degrees(acos(clamp(dotSun, -1., 1.)));
}

// P.1239 E layer, including the sunset decay and polar-night floor.
fn foE(q: vec2f) -> f32 {
    let ssn = min(160., p.sun.z);
    let flux = 63.7 + 0.728 * ssn + 0.00089 * ssn * ssn;
    let phi = radians(q.y);
    let c = cos(phi);
    let m = select(0.11 - 0.49*c, -1.93 + 1.92*c, abs(q.y) < 32.);
    let latitude = select(92. + 35.*c, 23. + 116.*c, abs(q.y) < 32.);
    let power = select(1.2, 1.31, abs(q.y) <= 12.);
    let chi = zenith(q);
    var light: f32;
    if chi < 90. {
        let correction = select(0., 6.27e-13 * pow(max(0.,chi-50.),8.), chi > 73.);
        light = pow(cos(radians(chi - correction)), power);
    } else {
        var decay = 0.28 * (90. - chi);
        let sunset = -tan(phi) * tan(p.sun.x);
        if abs(sunset) <= 1. {
            let hours = wrap(q.x - p.sun.y - degrees(acos(sunset)), 360.) / 15.;
            decay = max(decay, -1.4 * hours);
        }
        light = pow(0.072, power) * exp(decay);
    }
    let seasonal = pow(cos(min(abs(phi - p.sun.x), radians(80.))), m);
    let minimum = 1. + 0.021 * flux;
    return sqrt(sqrt(max((1. + 0.0094*(flux-66.))*seasonal*latitude*light, 0.004*minimum*minimum)));
}

fn maxHop(mid: vec2f) -> f32 {
    let ion = layer(mid);
    let x = max(2., ion.x / foE(mid));
    let m = ion.y;
    let b = m - 0.124 + (m*m - 4.) * (0.0215 + 0.005*sin(7.854/x - 1.9635));
    let z = 1. / (x*x);
    let factor = 12610. + z * (2140. + z * (-49720. + z * 688900.));
    return min(4000., 4780. + factor * (1./b - 0.303));
}

fn hopMuf(ion: vec2f, hop: f32) -> f32 {
    let height = R * (cos(1500./R) + sin(1500./R) / sqrt(ion.y*ion.y - 1.) - 1.);
    let a = hop / (2.*R);
    let rise = height + R*(1.-cos(a));
    return ion.x * length(vec2f(R*sin(a),rise)) / rise;
}

fn vertical(q: vec2f, flares: bool) -> f32 {
    let chi = zenith(q);
    let quiet = p.raster.w * pow(max(0.,cos(radians(0.881*chi))),1.3);
    let cell = vec2u(clamp(floor(vec2f((q.x+180.)/4., (90.-q.y)/2.)),vec2f(0.),vec2f(89.)));
    var flare = 0.;
    if flares { flare = readDrap(cell.y*90u+cell.x) / p.raster.z; }
    return select(quiet,0.,chi>=102.) + flare*sqrt(flare);
}

fn loss(ray: Ray, n: u32, hop: f32, flares: bool) -> f32 {
    let a = hop / (2.*R);
    let elevation = atan2(cos(a)-R/(R+300.),sin(a));
    let incidence = asin(R*cos(elevation)/(R+90.));
    let offset = R*(PI/2.-elevation-incidence)/hop;
    var total = 2.*f32(n-1u);
    for (var i=0u; i<n; i++) {
        let up = at(ray,(f32(i)+offset)/f32(n));
        let down = at(ray,(f32(i)+1.-offset)/f32(n));
        total += 0.5/cos(incidence)*(vertical(up,flares)+vertical(down,flares));
    }
    return total;
}

struct Mode {
    support: f32,
    muf: f32,
    loss: f32,
    hops: u32,
    storm: f32, // at high latitudes
}

fn strongest(ray: Ray, flares: bool) -> Mode {
    let mid = at(ray,0.5);
    let distance = ray.angle * R;
    let first = max(1u,u32(ceil(distance/maxHop(mid))));
    let bounds = deciles(mid);
    let storm = smoothstep(4.,9.,p.sun.w);
    var best = Mode(0.,1e6,0.,0u,0.);
    for (var n=first; n<=8u; n++) {
        let hop = max(50.,distance)/f32(n);
        var muf = 1e6;
        var exposure = 0.;
        for (var i=0u; i<n; i++) {
            let q = at(ray,(f32(i)+0.5)/f32(n));
            muf = min(muf,hopMuf(layer(q),hop));
            if best.hops > 0u && probability(muf,bounds) <= best.support { break; }
            // Modified dip, not geomagnetic latitude.
            if storm > 0. { exposure = max(exposure,smoothstep(45.,70.,abs(modip(q)))); }
        }
        let chance = probability(muf,bounds);
        if best.hops > 0u && chance <= best.support { continue; }
        let lost = loss(ray,n,hop,flares);
        let score = chance*(1.-smoothstep(30.,45.,lost))*(1.-storm*(0.1+0.4*exposure));
        // Like path.rs, keep the first mode even when it has no support.
        if best.hops == 0u || score > best.support { best = Mode(score,muf,lost,n,storm*exposure); }
        if score >= 1. { break; }
    }
    return best;
}

fn lookup(row: u32, x: f32) -> f32 {
    let at = clamp(x,0.,1.) * f32(COLUMNS-1u);
    let base = min(floor(at),f32(COLUMNS-2u));
    let i = row*COLUMNS + u32(base);
    return mix(readHeard(i),readHeard(i+1u),at-base);
}

// Chance of being heard, from the table made by chanceTable() in chance.ts. Colours end at 60%.
fn heard(ray: Ray) -> f32 {
    // Stay within the range of the data and the edge of the map.
    let path = Ray(ray.bearing,clamp(ray.angle,200.01/R,0.999*PI));
    let calm = strongest(path,false);
    var flare = 0.;
    // On the same path. Another one may take over, but it was the weaker one before.
    if p.heard.w > 1. && calm.hops > 0u {
        let hop = max(50.,path.angle*R)/f32(calm.hops);
        flare = loss(path,calm.hops,hop,true) - calm.loss;
    }
    let fair = min(calm.loss,80.);
    let z = lookup(calm.hops,path.angle/PI) + lookup(0u,p.raster.z/calm.muf/2.6)
        + p.heard.x*fair + p.heard.y*fair*fair - p.heard.z*flare;
    // Zelen and Severo's approximation of the normal distribution.
    let t = 1./(1.+0.2316419*abs(z));
    let sum = t*(0.31938153+t*(-0.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));
    let tail = exp(-z*z/2.)/sqrt(2.*PI)*sum;
    return min(1.,select(1.-tail,tail,z<0.)*(1.-0.4*calm.storm)/0.6);
}

// OVATION gives whole percents per degree. Blend them, with 65% as full colour.
fn glow(q: vec2f) -> u32 {
    let grid = vec2f(wrap(q.x,360.),q.y+90.);
    let base = vec2f(floor(grid.x),clamp(floor(grid.y),0.,179.));
    let f = grid - base;
    let i = u32(base.x)%360u*181u + u32(base.y);
    let j = (u32(base.x)+1u)%360u*181u + u32(base.y);
    let value = mix(mix(f32(readOval(i)),f32(readOval(j)),f.x),
                    mix(f32(readOval(i+1u)),f32(readOval(j+1u)),f.x),f.y);
    return u32(round(min(value/65.,1.)*255.));
}

fn pixel(id: vec2u) -> u32 {
    let xy = (p.view.xy + (vec2f(id.xy)+0.5)*p.view.zw/p.raster.xy)*vec2f(1.,-1.);
    let radius = length(xy);
    if radius > 1. { return 0u; }
    let ray = Ray(xy/max(radius,1e-12),radius*PI);
    let q = at(ray,1.);
    let night = saturate((zenith(q)-85.)/20.);
    var score: f32;
    if p.heard.w > 0. { score = heard(ray); } else { score = strongest(ray,true).support; }
    return u32(round(sqrt(max(score,0.))*255.)) | (u32(night*255.)<<8u) | (glow(q)<<16u) | 0xff000000u;
}
