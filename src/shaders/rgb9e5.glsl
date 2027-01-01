// Packs a texel of a float texture into the bytes of an RGB9_E5 texel, written to an RGBA8 render target
// since RGB9_E5 textures cannot be rendered to. Follows the reference encoder in:
// https://registry.khronos.org/OpenGL/extensions/EXT/EXT_texture_shared_exponent.txt

uniform highp sampler2D uSrc; // The level to pack is TEXTURE_BASE_LEVEL.

out vec4 fragColor;

void main() {
    vec3 c = clamp(texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).rgb, 0.0, 65408.0);
    float m = max(c.r, max(c.g, c.b));

    int e = max(0, int(floatBitsToUint(m) >> 23) - 111);
    float scale = uintBitsToFloat(uint(151 - e) << 23); // 2^(24 - e)

    if (floor(m * scale + 0.5) == 512.0) {
        e += 1;
        scale *= 0.5;
    }

    uvec3 q = uvec3(floor(c * scale + 0.5));
    uint rgb9e5 = q.r | (q.g << 9) | (q.b << 18) | (uint(e) << 27);

    fragColor = vec4(uvec4(rgb9e5, rgb9e5 >> 8, rgb9e5 >> 16, rgb9e5 >> 24) & 255u) / 255.0;
}
