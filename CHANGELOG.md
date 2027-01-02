# Changelog

All notable changes to spark.js are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- `showAttribution()` displays the "Powered by spark.js" link that the EULA asks for.
- `compress: false` option, in both `Spark` and `SparkGL`, to load images and generate mipmaps without the Spark codecs, into uncompressed R8, RG8 or RGBA8 textures. With `hdr` they are RGBA16F, or RGB9_E5 with the `"rgb9e5"` format or `preferLowQuality`. Instances created with `codecs: false` only produce uncompressed textures, and do not display the attribution.
- `SparkExternalTexture`, in `@ludicon/spark.js/three`, wraps the result of `encodeTexture` for three.js and destroys the GPU texture when it is disposed. Clones share the GPU texture, which is destroyed with the last one. three.js does not manage the resources behind a `THREE.ExternalTexture`.
- The result of `SparkGL.encodeTexture` has a `destroy()` method that deletes the WebGL texture.
- The three.js glTF plugin encodes textures with the wrap mode of their glTF sampler, so that the mipmaps of tiling textures are seamless.
- `outputLayer` option to encode into a layer of a texture array or a face of a cube map, in both `Spark` and `SparkGL`. (#57)
- `outputOrigin` option to encode into a rectangle of the output texture, to fill texture atlases such as the page cache of a virtual texture, in both `Spark` and `SparkGL`.
- `wrap` option (`"clamp"`, `"repeat"` or `"mirror"`) to control how the `"sharp"` mipmap filter treats the edges of the image, so that tiling textures get seamless mips. It works in both `Spark` and `SparkGL`.
- `resolveFormat(options)` returns the format that `encodeTexture` would produce for the given options (`format`, `sparkFormat`, `srgb`, `blockSize`), so the output texture can be created ahead of the first encode.
- Example: virtual texture ([WebGPU](https://ludicon.github.io/spark.js/virtual-texture.html), [WebGL](https://ludicon.github.io/spark.js/virtual-texture-gl.html)), a procedural texture of a million texels per side that is streamed into a compressed atlas one page at a time, with `outputOrigin`.
- Examples: video thumbnails encoded into a texture array ([WebGPU](https://ludicon.github.io/spark.js/thumbnails.html), [WebGL](https://ludicon.github.io/spark.js/thumbnails-gl.html)) and an environment map baked into a compressed cube map ([WebGPU](https://ludicon.github.io/spark.js/three-envmap.html), [WebGL](https://ludicon.github.io/spark.js/three-envmap-gl.html)).
- Example: SVG image with WebGL ([WebGL](https://ludicon.github.io/spark.js/svg-gl.html)).

### Changed

- `Spark.create` and `SparkGL.create` display the "Powered by spark.js" link in the page by default. Pass `attribution: false` to turn it off.
- **Breaking:** the `"magic"` mipmap filter is now called `"sharp"`. Values other than `"box"` still select the sharp filter at runtime, but the TypeScript types only accept `"box" | "sharp"`. (#60)
- `SparkGL` now defaults to `wrap: "clamp"` for the texture that it creates, instead of `"repeat"`, so that the default matches the mipmap filter and `Spark`. Pass `wrap: "repeat"` to keep the old behavior.
- The `"box"` mipmap filter is now a polyphase box filter that handles non multiple of two sizes correctly. The `"sharp"` filter assumes that each level is half the size of the previous one, so non power of two images use `"box"` instead. Both backends behave the same. (#59)
- `SparkGL` generates mipmaps with its own shaders, ported from the WebGPU backend, instead of `gl.generateMipmap`. It now honors `mipmapFilter`, `mipsAlphaScale` and `normal`, and the default filter is `"sharp"`, as in `Spark`. (#58)
- `Spark` uses the compute mipmap path on Firefox 162 and newer, so it gets the `"sharp"` filter there. Older versions still use the fragment shader path, because of [a Firefox bug](https://bugzilla.mozilla.org/show_bug.cgi?id=1977241) with sRGB storage views. (#1)
- In compatibility mode and on Firefox before 162, `Spark` mipmaps now weight colors by alpha and apply `mipsAlphaScale`.

### Fixed

- The textures that the three.js glTF plugin (`registerSparkLoader`, `createSparkPlugins`) creates are released when they are disposed, instead of leaking in `SparkGL` and being destroyed under their clones in `Spark`.
- `Spark` with `cacheTempResources` failed to encode an sRGB texture after a linear one of the same size.
- `Spark` with `cacheTempResources` failed to encode an image after a flipped or resized one of the same size.
- `SparkGL` averaged sRGB mipmaps in gamma space, which made them too dark. They are now filtered in linear space, like in `Spark`. (#58)
- `SparkGL` no longer stalls the GPU while saving the GL state: it uses `gl.isEnabled` instead of `gl.getParameter`.

## [0.1.6] - 2026-09-01

### Added

- WebGL textures as encode sources. (#56)
- Control over the output texture and the encoded mip levels. (#54)

### Fixed

- Edge bleeding when `cacheTempResources` is enabled. (#53)

## [0.1.5] - 2026-08-24

### Added

- Support for WebGPU compatibility mode. (#36)
- Support for `texture-compression-unaligned`. (#41)
- Video frames as encode sources.
- `outputTexture` reuse in `SparkGL`.
- `minSize` and `allocateMipmaps` options for `cacheTempResources`. (#50)
- `SparkGL` caches the source texture across encode calls. (#49)
- Playwright test suite. (#48)

### Fixed

- Alpha scale of the mip levels. (#52)
- Concurrent encodes with cached resources. (#51)
- `dispose()` in both `Spark` and `SparkGL`. (#47)
- Size of the intermediate render target. (#43)
- Use `UNPACK_FLIP_Y_WEBGL` instead of flipping manually. (#45)
- Temporary bitmaps created by `encodeTexture` are freed.

## [0.1.4] - 2026-04-14

### Added

- Support for encoding offscreen canvas elements.

### Fixed

- `flipY` when mipmaps are enabled.

## [0.1.3] - 2026-03-16

### Changed

- Improvements to the three.js `GLTFLoader` integration.

## [0.1.2] - 2026-03-06

### Changed

- Shaders are imported explicitly so that bundlers can eliminate the ones that are unused.

## [0.1.1] - 2026-03-05

### Added

- TypeScript type definitions.

## [0.1.0] - 2026-03-03

### Added

- `SparkGL`, the WebGL 2 backend.
- `dispose()`, the `generateMipmaps` and `mipmapFilter` options, and caching of temporary resources in `Spark`.
- `mipsAlphaScale` option, and a mipmaps example.
- Documentation of the API.

Earlier versions are not listed here, see the git history.

[Unreleased]: https://github.com/Ludicon/spark.js/compare/v0.1.6...HEAD
[0.1.6]: https://github.com/Ludicon/spark.js/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/Ludicon/spark.js/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/Ludicon/spark.js/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/Ludicon/spark.js/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Ludicon/spark.js/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/Ludicon/spark.js/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Ludicon/spark.js/compare/v0.0.9...v0.1.0
