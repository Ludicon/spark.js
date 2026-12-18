struct Params {
    colorMode: u32,
    alphaScale: f32,
};

const COLOR_SRGB        : u32 = 1u;
const COLOR_ALPHA       : u32 = 2u;
const COLOR_NORMAL      : u32 = 4u;
// In compat mode the scratch texture is plain rgba8unorm (no rgba8unorm-srgb view-format
// alias), so the fragment-shader mipmap path can't rely on hardware sRGB decode/encode.
// When this bit is set, mipmap_fs taps four texels, decodes each from sRGB, averages in
// linear, and re-encodes to sRGB byte values that the encoder will consume as-is.
const COLOR_SRGB_MANUAL : u32 = 8u;

@group(0) @binding(0) var src : texture_2d<f32>;
@group(0) @binding(1) var dst : texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var<uniform> params: Params;

fn srgb_to_linear_vec3(c: vec3<f32>) -> vec3<f32> {
    return select(pow((c + vec3f(0.055)) * vec3f(1.0 / 1.055), vec3f(2.4)),
        c * vec3f(1.0 / 12.92),
        c <= vec3f(0.04045)
    );
}
fn srgb_to_linear_vec4(c: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(srgb_to_linear_vec3(c.xyz), c.w);
}

fn linear_to_srgb_vec3(c: vec3<f32>) -> vec3<f32> {
    return select(
        1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055,
        c * 12.92,
        c <= vec3<f32>(0.0031308)
    );
}
fn linear_to_srgb_vec4(c: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(linear_to_srgb_vec3(c.xyz), c.w);
}

fn normalize_vec4(c: vec4<f32>) -> vec4<f32> {
    if (c.z == 0.0) {
        // If the normal is stored with only the XY components, there's no need to normalize.
        return c;
    }
    else {
        return vec4<f32>(saturate(0.5 * normalize(2 * c.xyz - 1) + 0.5), c.w);
    }
}

// The weights of the 3 source texels that the destination texel i overlaps in one dimension. The weights are
// the fraction of the footprint of the destination texel that each source texel covers. The footprint is
// src / dst texels wide, and src is either 2 * dst or 2 * dst + 1, so it never touches more than 3 texels.
// The computation uses integers, in units of 1 / dst texels. Returns the index of the first texel.
fn area_weights(i: i32, src: i32, dst: i32, w: ptr<function, vec3f>) -> i32 {
    let lo = i * src;
    let hi = lo + src;
    let first = lo / dst;
    for (var k = 0; k < 3; k++) {
        let a = max(lo, (first + k) * dst);
        let b = min(hi, (first + k + 1) * dst);
        (*w)[k] = f32(max(b - a, 0)) / f32(src);
    }
    return first;
}

// Clamp to edge, and decode the color if necessary.
fn load_texel(p: vec2<i32>, size: vec2<i32>) -> vec4<f32> {
    let c = textureLoad(src, clamp(p, vec2i(0), size - vec2i(1)), 0);
    if ((params.colorMode & COLOR_SRGB_MANUAL) != 0u) {
        return srgb_to_linear_vec4(c);
    }
    return c;
}

// Box filter that covers the whole footprint of the destination texel. For non power of two sizes that is
// 3x3 texels, where the texels at the border are partially covered. This is the exact box filter, which is
// the same as a polyphase filter with a box kernel. For even sizes the footprint is 2x2 texels.
fn area_filter(id: vec2<i32>, srcSize: vec2<i32>, dstSize: vec2<i32>) -> vec4<f32> {
    var wx: vec3f;
    var wy: vec3f;
    let first = vec2i(area_weights(id.x, srcSize.x, dstSize.x, &wx), area_weights(id.y, srcSize.y, dstSize.y, &wy));

    let alpha = (params.colorMode & COLOR_ALPHA) != 0;
    var sum = vec4f(0.0);
    var plain = vec3f(0.0);
    for (var j = 0; j < 3; j++) {
        for (var i = 0; i < 3; i++) {
            let w = wx[i] * wy[j];
            if (w > 0.0) {
                let c = load_texel(first + vec2i(i, j), srcSize);
                // With alpha, weight the colors by their alpha.
                sum += w * select(c, vec4f(c.rgb * c.a, c.a), alpha);
                plain += w * c.rgb;
            }
        }
    }

    if (alpha) {
        // Fully transparent areas keep the average of the colors.
        if (sum.a > 1.0 / 256.0) {
            sum = vec4f(sum.rgb / sum.a, sum.a);
        } else {
            sum = vec4f(plain, sum.a);
        }
    }
    return sum;
}

@compute @workgroup_size(8, 8)
fn mipmap(@builtin(global_invocation_id) id : vec3<u32>) {
    let dstSize = textureDimensions(dst).xy;
    if (id.x >= dstSize.x || id.y >= dstSize.y) {
        return;
    }

    // Keep the sampler in the layout, the other filters use it.
    _ = smp;

    // @@ We could normalize/reconstruct normals before averaging.
    var color = area_filter(vec2i(id.xy), vec2i(textureDimensions(src, 0)), vec2i(dstSize));

    // This would be the single sample implementation:
    // let uv = (vec2f(id.xy) + vec2f(0.5)) * size_rcp;
    // var color = textureSampleLevel(src, smp, vec2f(uv.x, uv.y), 0);

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }
    else {
        if ((params.colorMode & COLOR_SRGB) != 0) {
            color = linear_to_srgb_vec4(color);
        }
        if ((params.colorMode & COLOR_ALPHA) != 0) {
            color.a = color.a * params.alphaScale;
        }
    }

    textureStore(dst, id.xy, color);
}

// Simple version without shared memory (for comparison)
// Note: this version does not have alpha weighting.
@compute @workgroup_size(8, 8)
fn sharp_mipmap_simple(@builtin(global_invocation_id) id: vec3<u32>) {

    let dstSize = textureDimensions(dst).xy;
    if (id.x >= dstSize.x || id.y >= dstSize.y) {
        return;
    }

    let sizeRcp = vec2f(0.5) / vec2f(dstSize);
    let base = 2.0 * vec2<f32>(id.xy) - vec2<f32>(0.5, 0.5); // - 1 + 0.5

    let w = array<f32, 4>(-0.125, 0.625, 0.625, -0.125);

    var accum = vec4<f32>(0.0);

    // 4x4 taps around (base.x, base.y):
    for (var j = 0; j < 4; j = j + 1) {
        let v = (base.y + f32(j)) * sizeRcp.y;

        var row = vec4<f32>(0.0);
        for (var i = 0; i < 4; i = i + 1) {
            let u = (base.x + f32(i)) * sizeRcp.x;

            row = row + w[i] * textureSampleLevel(src, smp, vec2f(u, v), 0);
        }

        accum = accum + w[j] * row;
    }

    var color = accum;

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }
    else {
        if ((params.colorMode & COLOR_SRGB) != 0) {
            color = linear_to_srgb_vec4(color);
        }
        if ((params.colorMode & COLOR_ALPHA) != 0) {
            color.a = color.a * params.alphaScale;
        }
    }

    textureStore(dst, id.xy, color);
}

const KERNEL_SIZE = 4u;
const WORKGROUP_SIZE = 8u;
const TILE_SIZE = (WORKGROUP_SIZE * 2 + 2); // 18
const N = TILE_SIZE * TILE_SIZE;
const W = WORKGROUP_SIZE * WORKGROUP_SIZE;

// Shared memory for optimized mipmap computation
// For 8x8 workgroup, we need 8*2+2 = 18 pixels in each dimension (with 4-tap kernel)
var<workgroup> sharedData: array<f32, 4 * N>;

@compute @workgroup_size(WORKGROUP_SIZE, WORKGROUP_SIZE)
fn sharp_mipmap(
    @builtin(global_invocation_id) id: vec3<u32>,
    @builtin(local_invocation_id) local_id: vec3<u32>,
    @builtin(workgroup_id) group_id: vec3<u32>
) {
    let dstSize = textureDimensions(dst).xy;

    // Load data into shared memory cooperatively
    let sizeRcp = vec2f(0.5) / vec2f(dstSize);
    let groupBase = vec2f(group_id.xy * WORKGROUP_SIZE);
    let srcBase = 2.0 * groupBase - vec2f(0.5);

    const samplesPerThread = (N + W - 1u) / W; // 6
    let threadIdx = local_id.y * WORKGROUP_SIZE + local_id.x;

    for (var s = 0u; s < samplesPerThread; s = s + 1u) {
        let flatIdx = threadIdx + s * W;
        if (flatIdx < N) {
            let sharedY = flatIdx / TILE_SIZE;
            let sharedX = flatIdx % TILE_SIZE;

            let srcPos = srcBase + vec2f(f32(sharedX), f32(sharedY));
            let uv = srcPos * sizeRcp;

            let color = textureSampleLevel(src, smp, uv, 0);
            sharedData[0 * N + flatIdx] = color.r;
            sharedData[1 * N + flatIdx] = color.g;
            sharedData[2 * N + flatIdx] = color.b;
            sharedData[3 * N + flatIdx] = color.a;
        }
    }

    // Synchronize to ensure all data is loaded
    workgroupBarrier();

    // Check bounds
    if (id.x >= dstSize.x || id.y >= dstSize.y) {
        return;
    }

    // Perform 4x4 convolution using shared memory
    let w = array<f32, 4>(-0.125, 0.625, 0.625, -0.125);
    let sharedOffset = local_id.y * 2u * TILE_SIZE + local_id.x * 2u;

    var colorSum = vec4<f32>(0.0);

    // TODO: We could convolve each channel separately and branch based on the channel mask.
    for (var j = 0u; j < 4u; j = j + 1u) {
        var row = vec4<f32>(0.0);
        for (var i = 0u; i < 4u; i = i + 1u) {
            let sharedIdx = sharedOffset + j * TILE_SIZE + i;
            let c = vec4f(sharedData[sharedIdx], sharedData[N + sharedIdx], sharedData[2 * N + sharedIdx], sharedData[3 * N + sharedIdx]);
            row = row + w[i] * c;
        }
        colorSum = colorSum + w[j] * row;
    }

    var color = colorSum;

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }
    else {
        if ((params.colorMode & COLOR_SRGB) != 0) {
            color = linear_to_srgb_vec4(color);
        }
        if ((params.colorMode & COLOR_ALPHA) != 0) {
            color.a = color.a * params.alphaScale;
        }
    }

    textureStore(dst, id.xy, color);
}

@compute @workgroup_size(8, 8)
fn resize(@builtin(global_invocation_id) id : vec3<u32>) {
    let dstSize = textureDimensions(dst).xy;
    if (id.x >= dstSize.x || id.y >= dstSize.y) {
        return;
    }

    let uv = (vec2f(id.xy) + vec2f(0.5)) / vec2f(dstSize);
    var color = textureSampleLevel(src, smp, uv, 0);

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }
    else if ((params.colorMode & COLOR_SRGB) != 0) {
        color = linear_to_srgb_vec4(color);
    }

    textureStore(dst, id.xy, color);
}

@compute @workgroup_size(8, 8)
fn flipy(@builtin(global_invocation_id) id : vec3<u32>) {
    let dstSize = textureDimensions(dst).xy;
    if (id.x >= dstSize.x || id.y >= dstSize.y) {
        return;
    }

    let uv = (vec2f(f32(id.x), f32(dstSize.y - 1u - id.y)) + vec2f(0.5)) / vec2f(dstSize);
    var color = textureSampleLevel(src, smp, uv, 0);

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }
    else if ((params.colorMode & COLOR_SRGB) != 0) {
        color = linear_to_srgb_vec4(color);
    }

    textureStore(dst, id.xy, color);
}

// Fullscreen vertex shader
struct VSOutput {
	@builtin(position) pos: vec4<f32>,
	@location(0) tex : vec2<f32>
};

@vertex
fn fullscreen_vs(@builtin(vertex_index) vertexIndex : u32) -> VSOutput {

	var pos = array<vec2<f32>, 4>(
		vec2<f32>(-1.0,  1.0),
		vec2<f32>( 1.0,  1.0),
		vec2<f32>(-1.0, -1.0),
		vec2<f32>( 1.0, -1.0)
	);

	var tex = array<vec2<f32>, 4>(
		vec2<f32>(0.0, 0.0),
		vec2<f32>(1.0, 0.0),
		vec2<f32>(0.0, 1.0),
		vec2<f32>(1.0, 1.0)
	);

	var vs_output : VSOutput;
	vs_output.tex = tex[vertexIndex];
	vs_output.pos = vec4<f32>(pos[vertexIndex], 0.0, 1.0);
	return vs_output;
}

@fragment
fn mipmap_fs(@builtin(position) pos : vec4<f32>, @location(0) uv : vec2<f32>) -> @location(0) vec4<f32> {

    // Keep the sampler in the layout, the other fragment shaders use it.
    _ = smp;

    let srcSize = vec2i(textureDimensions(src, 0));
    let dstSize = max(srcSize / 2, vec2i(1));

    // The texture is either an sRGB view that is decoded by the hardware, and the render target encodes, or a
    // plain texture with sRGB bytes that we decode and encode here (COLOR_SRGB_MANUAL).
    var color = area_filter(vec2i(pos.xy), srcSize, dstSize);

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    } else {
        if ((params.colorMode & COLOR_SRGB_MANUAL) != 0u) {
            color = linear_to_srgb_vec4(color);
        }
        if ((params.colorMode & COLOR_ALPHA) != 0) {
            color.a = color.a * params.alphaScale;
        }
    }

    return color;
}

@fragment
fn resize_fs(@location(0) uv : vec2<f32>) -> @location(0) vec4<f32> {

    var color = textureSample(src, smp, uv);

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }

    return color;
}

@fragment
fn flipy_fs(@location(0) uv : vec2<f32>) -> @location(0) vec4<f32> {

    var color = textureSample(src, smp, vec2(uv.x, 1 - uv.y));

    if (params.colorMode == COLOR_NORMAL) {
        color = normalize_vec4(color);
    }

    return color;
}


@group(0) @binding(1) var<storage, read_write> global_counters: array<atomic<u32>, 3>;

var<workgroup> local_opaque: atomic<u32>;
var<workgroup> local_grayscale: atomic<u32>;
var<workgroup> local_invalid_normals: atomic<u32>;

@compute @workgroup_size(8, 8)
fn detect_channel_count(@builtin(global_invocation_id) global_id: vec3<u32>,
        @builtin(local_invocation_index) local_id: u32) {

    if (local_id == 0u) {
        atomicStore(&local_opaque, 1u);
        atomicStore(&local_grayscale, 1u);
        atomicStore(&local_invalid_normals, 0u);
    }
    workgroupBarrier();

    let tex_size = textureDimensions(src);
    if (global_id.x < tex_size.x && global_id.y < tex_size.y) {

        let color = textureLoad(src, vec2<i32>(global_id.xy), 0);

        // Alpha check
        if (color.a < 1.0) {
            atomicStore(&local_opaque, 0u);
        }

        // Grayscale check
        if (color.r != color.g || color.g != color.b) {
            atomicStore(&local_grayscale, 0u);
        }

        // Normal check
        let n = color.rgb * 2.0 - vec3(1.0);
        let len = length(n);

        if (abs(len - 1.0) > 0.2 || n.z < -0.1) {
            atomicAdd(&local_invalid_normals, 1u);
        }
    }

    workgroupBarrier();

    if (local_id == 0u) {
        // If not opaque, write not-opaque flag.
        if (atomicLoad(&local_opaque) == 0u) {
            atomicStore(&global_counters[0], 1u);
        }

        // If not greyscale, write not greyscale flag.
        if (atomicLoad(&local_grayscale) == 0u) {
            atomicStore(&global_counters[1], 1u);
        }

        // Add number of texels that are not normal.
        atomicAdd(&global_counters[2], atomicLoad(&local_invalid_normals));
    }
}


// @@ Compute RMSE?
