@group(0) @binding(1) var<storage, read> layers: array<vec2f>;
@group(0) @binding(2) var<storage, read> magnetic: array<f32>;
@group(0) @binding(3) var<storage, read> factors: array<vec2f>;
@group(0) @binding(4) var<storage, read> drap: array<f32>;
@group(0) @binding(5) var<storage, read> oval: array<u32>;
@group(0) @binding(6) var<storage, read_write> pixels: array<u32>;
@group(0) @binding(7) var<storage, read> chances: array<f32>;

fn readLayers(i: u32) -> vec2f { return layers[i]; }
fn readMagnetic(i: u32) -> f32 { return magnetic[i]; }
fn readFactors(i: u32) -> vec2f { return factors[i]; }
fn readDrap(i: u32) -> f32 { return drap[i]; }
fn readOval(i: u32) -> u32 { return oval[i]; }
fn readHeard(i: u32) -> f32 { return chances[i]; }

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    if any(id.xy >= vec2u(p.raster.xy)) { return; }
    pixels[id.y*u32(p.raster.x)+id.x] = pixel(id.xy);
}
