// Packs a mip level of a float texture into rgb9e5ufloat texels, which cannot be rendered or written as
// storage textures. The result is written to a buffer that is then copied into the texture.

@group(0) @binding(0) var src : texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> dst : array<u32>;

// 9 bit mantissas with a shared 5 bit exponent. Follows the reference encoder in:
// https://registry.khronos.org/OpenGL/extensions/EXT/EXT_texture_shared_exponent.txt
fn pack_rgb9e5(color : vec3f) -> u32 {
    let c = clamp(color, vec3f(0.0), vec3f(65408.0)); // The largest representable value.
    let m = max(c.r, max(c.g, c.b));

    // floor(log2(m)) is taken from the bits of the float, so that it is exact.
    var e = max(0, i32(bitcast<u32>(m) >> 23u) - 111);
    var scale = bitcast<f32>(u32(151 - e) << 23u); // 2^(24 - e)

    // The largest mantissa may round up to 512.
    if (floor(m * scale + 0.5) == 512.0) {
        e += 1;
        scale *= 0.5;
    }

    let q = vec3u(floor(c * scale + vec3f(0.5)));
    return q.r | (q.g << 9u) | (q.b << 18u) | (u32(e) << 27u);
}

@compute @workgroup_size(8, 8)
fn pack(@builtin(global_invocation_id) id : vec3<u32>) {
    let size = textureDimensions(src);
    if (id.x >= size.x || id.y >= size.y) {
        return;
    }

    // Rows are aligned to 256 bytes, as required by copyBufferToTexture.
    let stride = (size.x + 63u) & ~63u;
    dst[id.y * stride + id.x] = pack_rgb9e5(textureLoad(src, vec2i(id.xy), 0).rgb);
}
