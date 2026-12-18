// Generates one mip level of an RGBA8 texture, a port of the mipmap shaders in utils.wgsl.
//
// The source level is TEXTURE_BASE_LEVEL of uSrc, which is fetched as lod 0, and the destination
// is the next level, attached to the framebuffer. WebGL has no sRGB views of an RGBA8 texture, so
// the filter decodes the sRGB values itself and filters in linear space.

uniform sampler2D uSrc;
uniform int uColorMode;
uniform int uFilter; // FILTER_BOX or FILTER_SHARP.
uniform float uAlphaScale;

out vec4 fragColor;

const int COLOR_SRGB = 1;
const int COLOR_ALPHA = 2;
const int COLOR_NORMAL = 4;

const int FILTER_BOX = 0;
const int FILTER_SHARP = 1;

ivec2 gSrcSize;
vec2 gScale; // Size of a destination texel in source texels.
bool gExact; // True when every destination texel covers exactly 2x2 source texels.

vec3 srgbToLinear(vec3 c) {
    return mix(pow((c + 0.055) * (1.0 / 1.055), vec3(2.4)), c * (1.0 / 12.92), lessThanEqual(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
    return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
}

vec4 normalizeNormal(vec4 c) {
    if (c.z == 0.0) {
        // If the normal is stored with only the XY components, there's no need to normalize.
        return c;
    }
    return vec4(clamp(0.5 * normalize(2.0 * c.xyz - 1.0) + 0.5, 0.0, 1.0), c.w);
}

// Clamp to edge, and decode the color if necessary.
vec4 fetchTexel(ivec2 p) {
    vec4 c = texelFetch(uSrc, clamp(p, ivec2(0), gSrcSize - 1), 0);
    if ((uColorMode & COLOR_SRGB) != 0) {
        c.rgb = srgbToLinear(c.rgb);
    }
    return c;
}

// Bilinear sample at a position given in source texels, where the center of texel i is at i.
// The filter is applied after decoding the colors.
vec4 load(vec2 p) {
    if (gExact) {
        return fetchTexel(ivec2(floor(p + 0.5)));
    }

    ivec2 i0 = ivec2(floor(p));
    vec2 f = p - vec2(i0);
    vec4 c00 = fetchTexel(i0);
    vec4 c10 = fetchTexel(i0 + ivec2(1, 0));
    vec4 c01 = fetchTexel(i0 + ivec2(0, 1));
    vec4 c11 = fetchTexel(i0 + ivec2(1, 1));
    return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

// The weights of the 3 source texels that the destination texel i overlaps in one dimension, starting at the
// texel that is returned. The weights are the fraction of the footprint of the destination texel that each
// source texel covers. The footprint is src / dst texels wide, and src is either 2 * dst or 2 * dst + 1,
// so it never touches more than 3 texels. The computation uses integers, in units of 1 / dst texels.
int areaWeights(int i, int src, int dst, out vec3 w) {
    int lo = i * src;
    int hi = lo + src;
    int first = lo / dst;
    for (int k = 0; k < 3; k++) {
        int a = max(lo, (first + k) * dst);
        int b = min(hi, (first + k + 1) * dst);
        w[k] = float(max(b - a, 0)) / float(src);
    }
    return first;
}

// Box filter that covers the whole footprint of the destination texel. For non power of two sizes that is
// 3x3 texels, where the texels at the border are partially covered. This is the exact box filter, which is
// the same as a polyphase filter with a box kernel, but it takes a single pass. For even sizes the
// footprint is 2x2 texels.
vec4 areaFilter(ivec2 id, ivec2 dstSize) {
    vec3 wx, wy;
    ivec2 first = ivec2(areaWeights(id.x, gSrcSize.x, dstSize.x, wx), areaWeights(id.y, gSrcSize.y, dstSize.y, wy));

    bool alpha = (uColorMode & COLOR_ALPHA) != 0;
    vec4 sum = vec4(0.0);
    float aSum = 0.0;
    for (int j = 0; j < 3; j++) {
        for (int i = 0; i < 3; i++) {
            float w = wx[i] * wy[j];
            if (w > 0.0) {
                vec4 c = fetchTexel(first + ivec2(i, j));
                if (alpha) {
                    // Weight the colors by their alpha.
                    sum += w * vec4(c.rgb * c.a, c.a);
                } else {
                    sum += w * c;
                }
            }
        }
    }

    if (alpha) {
        // Fully transparent areas keep the average of the colors instead.
        if (sum.a > 1.0 / 256.0) {
            sum.rgb /= sum.a;
        } else {
            sum.rgb = vec3(0.0);
            for (int j = 0; j < 3; j++) {
                for (int i = 0; i < 3; i++) {
                    sum.rgb += wx[i] * wy[j] * fetchTexel(first + ivec2(i, j)).rgb;
                }
            }
        }
    }
    return sum;
}

void main() {
    gSrcSize = textureSize(uSrc, 0);
    ivec2 dstSize = max(gSrcSize / 2, ivec2(1));
    gScale = vec2(gSrcSize) / vec2(dstSize);
    gExact = all(equal(gSrcSize, 2 * dstSize));

    vec2 id = floor(gl_FragCoord.xy);
    vec4 color = vec4(0.0);

    if (uFilter == FILTER_SHARP) {
        // 4x4 filter with sharpening properties, centered around the 2x2 footprint of the box filter.
        const float w[4] = float[4](-0.125, 0.625, 0.625, -0.125);

        for (int j = 0; j < 4; j++) {
            vec4 row = vec4(0.0);
            for (int i = 0; i < 4; i++) {
                vec2 p = (2.0 * id - 0.5 + vec2(float(i), float(j))) * (0.5 * gScale) - 0.5;
                row += w[i] * load(p);
            }
            color += w[j] * row;
        }
    } else {
        color = areaFilter(ivec2(id), dstSize);
    }

    if (uColorMode == COLOR_NORMAL) {
        color = normalizeNormal(color);
    } else {
        if ((uColorMode & COLOR_SRGB) != 0) {
            color.rgb = linearToSrgb(color.rgb);
        }
        if ((uColorMode & COLOR_ALPHA) != 0) {
            color.a = color.a * uAlphaScale;
        }
    }

    fragColor = color;
}
