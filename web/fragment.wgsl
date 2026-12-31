@group(0) @binding(1) var layers: texture_2d<f32>;
fn readLayers(i: u32) -> vec2f {
    return textureLoad(layers, vec2i(vec2u(i % 73u, i / 73u)), 0).xy;
}
@group(0) @binding(2) var magnetic: texture_2d<f32>;
fn readMagnetic(i: u32) -> f32 {
    return textureLoad(magnetic, vec2i(vec2u(i % 91u, i / 91u)), 0).x;
}
@group(0) @binding(3) var factors: texture_2d<f32>;
fn readFactors(i: u32) -> vec2f {
    return textureLoad(factors, vec2i(vec2u(i % 24u, i / 24u)), 0).xy;
}
@group(0) @binding(4) var drap: texture_2d<f32>;
fn readDrap(i: u32) -> f32 {
    return textureLoad(drap, vec2i(vec2u(i % 90u, i / 90u)), 0).x;
}
@group(0) @binding(5) var oval: texture_2d<u32>;
fn readOval(i: u32) -> u32 {
    return textureLoad(oval, vec2i(vec2u(i % 181u, i / 181u)), 0).x;
}
@group(0) @binding(7) var chances: texture_2d<f32>;
fn readHeard(i: u32) -> f32 {
    return textureLoad(chances, vec2i(vec2u(i % COLUMNS, i / COLUMNS)), 0).x;
}

@fragment
fn main(@builtin(position) pos: vec4f) -> @location(0) vec4u {
    let v = pixel(vec2u(pos.xy));
    return vec4u(v, v>>8u, v>>16u, v>>24u) & vec4u(255u);
}
