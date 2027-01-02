# spark.js API Documentation

This document describes the API for both `Spark` (WebGPU) and `SparkGL` (WebGL2) classes. Both classes share nearly identical APIs, with only minor differences in initialization and return types.

## Table of Contents

- [Overview](#overview)
- [Initialization](#initialization)
- [Core Methods](#core-methods)
- [Format Selection](#format-selection)
- [Advanced Usage](#advanced-usage)
- [three.js Integration](#threejs-integration)

---

## Overview

*spark.js* provides two main classes:

- **`Spark`** - WebGPU-based encoder
- **`SparkGL`** - WebGL2-based encoder

Both classes provide the same encoding API and options with some minor differences. The primary differences are:

| Feature           | `Spark` (WebGPU)                        | `SparkGL` (WebGL2)                        |
| ----------------- | ------------------------------------- | --------------------------------------- |
| Initialization    | `async Spark.create(device, options)` | `SparkGL.create(gl, options)`           |
| `encodeTexture()` | Returns `GPUTexture`                  | Returns object with `.texture` property |

### Core Methods

- [`encodeTexture(source, options)`](#encodetexturesource-options--promisegputexture-spark-or-promisetexture-format--sparkgl) - Load and encode an image to a compressed GPU texture
- [`getSupportedFormats()`](#getsupportedformats--string) - Get list of supported compression formats
- [`isFormatSupported(format)`](#isformatsupportedformat--boolean) - Check if a specific format is supported
- [`resolveFormat(options)`](#resolveformatoptions) - Get the format `encodeTexture` would produce for the given options
- [`freeTempResources()`](#freetempresources) - Free cached temporary GPU resources

---

## Initialization

### WebGPU

```js
import { Spark } from "@ludicon/spark.js"

// Get required features for spark.js
const adapter = await navigator.gpu.requestAdapter()
const requiredFeatures = Spark.getRequiredFeatures(adapter)

// Create device with required features
const device = await adapter.requestDevice({ requiredFeatures })

// Create spark instance
const spark = await Spark.create(device, options)
```

#### `Spark.create(device, options)`

Creates a new `Spark` instance for WebGPU.

**Parameters:**

- `device` (`GPUDevice`) - WebGPU device with required features enabled
- `options` (`Object`, optional) - Configuration options:
  - `preload` (`boolean` or `string[]`, default: `false`) - Whether to preload all or a subset of the encoder pipelines. Pipelines that are not preloaded are compiled on-demand when first used.
  - `cacheTempResources` (`boolean` or `object`, default: `false`) - Whether to cache temporary resources for reuse across `encodeTexture` calls. Cached resources grow to fit the largest encode and are freed by `freeTempResources()` or `dispose()`. Improves performance when encoding multiple textures. Pass an object to enable caching and control the allocation (see [Resource Caching](#resource-caching)).
  - `verbose` (`boolean`, default: `false`) - Enable verbose logging for debugging.
  - `codecs` (`boolean`, default: `true`) - Whether the Spark codecs can be used. When `false`, textures are never compressed: `compress` is `false` by default and passing `true` throws, no codec is loaded, and the attribution is not displayed.
  - `attribution` (`boolean`, default: same as `codecs`) - Display the "Powered by spark.js" link that the [EULA](https://ludicon.com/sparkjs/eula.html) asks for. See [Attribution](README.md#attribution).
  - `useTimestampQueries` (`boolean`, default: `false`) - Enable GPU timestamp queries for performance profiling (requires `timestamp-query` feature and enabling unsafe WebGPU features in the browser).

**Returns:** `Promise<Spark>` - Initialized `Spark` instance.

Compatibility-mode codepaths are auto-enabled when the device doesn't expose the `"core-features-and-limits"` feature.

#### `Spark.getRequiredFeatures(adapter)` → `string[]`

Static method that inspects a WebGPU adapter and returns the list of features required by spark.js.

**Parameters:**

- `adapter` (`GPUAdapter`) - WebGPU adapter from `navigator.gpu.requestAdapter()`

**Returns:** `string[]` - Array of feature names to request (e.g., `["texture-compression-bc", "texture-compression-astc"]`)

### WebGL2

```js
import { SparkGL } from "@ludicon/spark.js"

// Create WebGL2 context
const canvas = document.createElement("canvas")
const gl = canvas.getContext("webgl2")

// Create spark instance
const spark = SparkGL.create(gl, options)
```

#### `SparkGL.create(gl, options)`

Creates a new `SparkGL` instance for WebGL2.

**Parameters:**

- `gl` (`WebGL2RenderingContext`) - WebGL2 context. Required extensions are automatically enabled.
- `options` (`Object`, optional) - Configuration options:
  - `preload` (`boolean` or `string[]`, default: `false`) - Whether to preload shader programs. Can be:
    - `false` - Load shaders on-demand
    - `true` - Preload all supported formats
    - `string[]` - Array of format names to preload (e.g., `["bc7", "astc"]`)
  - `cacheTempResources` (`boolean` or `object`, default: `false`) - Whether to cache temporary resources for reuse across `encodeTexture` calls. Cached resources grow to fit the largest encode and are freed by `freeTempResources()` or `dispose()`. Improves performance when encoding multiple textures. Pass an object to enable caching and control the allocation (see [Resource Caching](#resource-caching)).
  - `verbose` (`boolean`, default: `false`) - Enable verbose logging for debugging.
  - `codecs` (`boolean`, default: `true`) - Whether the Spark codecs can be used. When `false`, textures are never compressed: `compress` is `false` by default and passing `true` throws, no codec is loaded, and the attribution is not displayed.
  - `attribution` (`boolean`, default: same as `codecs`) - Display the "Powered by spark.js" link that the [EULA](https://ludicon.com/sparkjs/eula.html) asks for. See [Attribution](README.md#attribution).
  - `validateShaders` (`boolean`, default: `false`) - Enable WebGL shader validation. Only enable thsi for debuggigng, as it disables async shader compilation.

**Returns:** `SparkGL` - Initialized `SparkGL` instance.

---

## Core Methods

### `encodeTexture(source, options)`

Loads an image and encodes it to a compressed GPU texture.

**Parameters:**

- **`source`** (`string | Blob | HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas | VideoFrame | GPUTexture | { texture: WebGLTexture, width, height }`)  
  The image to encode. Can be:
  - URL string (loads image automatically)
  - `Blob` (encoded image bytes; decoded internally via `ImageDecoder` when supported, else `createImageBitmap`)
  - DOM `<img>` element
  - `ImageBitmap` object
  - `HTMLCanvasElement`
  - `OffscreenCanvas`
  - `VideoFrame`
  - `GPUTexture` (WebGPU only)
  - `{ texture: WebGLTexture, width, height }` (WebGL only) - A WebGL texture with its size, since WebGL cannot query it. Only level 0 is read; mipmaps are generated by *Spark* when requested. Store sRGB data in a non-sRGB format such as `RGBA8`, as for image sources. With `flipY` or mipmaps the texture is copied first and must be color-renderable; otherwise it is encoded in place and only its `TEXTURE_BASE_LEVEL` is temporarily changed.

- **`options`** (`Object`, optional)
  Configuration options for encoding:
  - **`format`** (`string`)
    Desired block compression format. The format can be specified in several different ways:
    - **Channel mask**: `"r"`, `"rg"`, `"rgb"`, `"rgba"` - Auto-selects the best format based on device capabilities.

    - **Explicit format**: An explicit format name: `"bc1-rgb"`, `"bc7-rgba"`, `"astc-4x4-rgb"`, `"etc2-rgb"`, `"eac-r"`, etc. See the [Supported Formats](#supported-formats)) for a list of supported formats.

    - **Substring**: `"bc1"`, `"bc7"`, `"astc"`, `"etc2"`, etc. - Chooses the first matching format.

    - **Auto-detect**: `"auto"` - Analyzes image to determine the channel count. This is available in WebGPU only and has some overhead. It's always recommended to specify the format through one of the other methods.

    Default: `rgb`.

  - **`compress`** (`boolean`, default: `true`)
    Set to `false` to skip the Spark codecs and produce an uncompressed `r8unorm`, `rg8unorm` or `rgba8unorm` texture (R8, RG8 or RGBA8 in WebGL), according to the channels of `format`. `"rgb"` is stored as RGBA and keeps the alpha of the source. The image is not resized to a multiple of 4, and generated mip chains go down to 1x1. Writing into a caller's `r8unorm` or `rg8unorm` `GPUTexture` requires `RENDER_ATTACHMENT` usage.

    With `hdr`, the texture is `rgba16float` (`rgb` or `rgba`; alpha is preserved). `preferLowQuality` with `rgb` selects `rgb9e5ufloat` instead, at half the memory. The `"rgb9e5"` format selects it too, and implies both `hdr` and `compress: false`. sRGB source textures are decoded to linear. In WebGL, mipmaps, `rgb9e5` and `WebGLTexture` inputs require `EXT_color_buffer_float`. In WebGPU, `rgba32float` sources require `float32-filterable` when they are converted, and `rgb9e5` is limited by `maxStorageBufferBindingSize` (8192x4096 by default).

  - **`preferLowQuality`** (`boolean`)
    Hint for the automatic format selector. When the input format is `"rgb"` it chooses 8 bit per block formats like `"bc1"` or `"etc2"` instead of `"bc7"` or `"astc"`. Default: `false`.

  - **`generateMipmaps`** or **`mips`** (`boolean`)
    Whether to generate mipmaps. Default: `false`.

  - **`mipmapCount`** (`number`)
    Number of mip levels of the output texture. With `generateMipmaps`, all of them are generated and encoded; without, only level 0 is encoded and the other levels are left for later encodes with `outputTexture` and `outputMipLevel` (see [Progressive Loading](#progressive-loading)). An explicit count is clamped to the full chain down to 1×1. Default: the chain down to 4×4 with `generateMipmaps`, otherwise `1`.

  - **`mipmapFilter`** (`string`)
    The filter to use for mipmap generation:
    
    - `"box"` - Polyphase box filter that averages the area covered by each texel of the next level.
    - `"sharp"` - Higher quality 4x4 filter with sharpening properties. Only used for power of two sizes, other sizes fall back to `"box"`.
      Default: `"sharp"`.
    
  - **`wrap`** (`string`)
    How the mipmap filter treats the edges of the image: `"clamp"` (repeat the edge texels), `"repeat"` (tile the image) or `"mirror"` (tile the image, mirroring every other copy). Use `"repeat"` for tiling textures so that the mipmaps stay seamless. Only the `"sharp"` filter reads past the edges, so this has no effect on `"box"`. In `SparkGL` this also sets the wrap mode of the texture that it creates. `Spark` never touches the sampler of your texture, so you have to use a matching sampler. Default: `"clamp"`.
  
  - **`mipsAlphaScale`** (`number[]`)
    Optional array of alpha scale values to apply to each generated mipmap level. The array should contain one value per mipmap level (starting with mip level 1, since level 0 is the base image). Each value multiplies the alpha channel of the corresponding mipmap level. Values greater than 1.0 increase opacity, while values less than 1.0 increase transparency. This is useful for techniques like alpha-tested mipmaps where you want to compensate for alpha loss at lower mip levels. If the array is shorter than the number of mipmap levels, the last value is used for remaining levels. Only applies when `generateMipmaps` is `true`. Default: `undefined` (no scaling applied).
  
  - **`srgb`** (`boolean`)
    Whether to encode the image using an as sRGB format. This also affects mipmap generation. The `srgb` mode can also be inferred from the `format`. Default: `false`.
  
  - **`normal`** (`boolean`)
    Whether to interpret the image as a normal map. This affects automatic format selection favoring the use of `"bc5"` and `"eac-rg"` formats. Default: `false`.
  
  - **`flipY`** (`boolean`)
    Whether to vertically flip the image before encoding. Default: `false`.
  
  - **`outputTexture`** (`GPUTexture` for `Spark`, texture description for `SparkGL`)
    To avoid creating texture resources dynamically you can use a previously allocated texture to write the encoded data into. You can either use the returned object from a previous call to `encodeTexture` or create one on your own. The format of the texture must match the result of [`resolveFormat`](#resolveformatoptions) with the same options. The dimensions and `mipmapCount` of the texture must be large enough to accommodate the output, and in WebGPU the texture must have `COPY_DST` usage. To update only part of the texture, use `outputMipLevel`, `outputLayer` and `outputOrigin`. Default: `undefined`.
  
  - **`outputMipLevel`** (`number`)
    Mip level of `outputTexture` to write into. The first level of the encoded texture goes here, generated mipmaps follow at the next levels, and other levels are left untouched. Requires `outputTexture`. See [Progressive Loading](#progressive-loading). Default: `undefined` (level 0).
  
  - **`outputLayer`** (`number`)
    Array layer of `outputTexture` to write into: an element of a texture array, or a face of a cube map (faces are layers 0–5 in the order +X, −X, +Y, −Y, +Z, −Z). Requires `outputTexture`. For `Spark` (WebGPU), this is a 2D `GPUTexture` with several layers (a cube map has 6). For `SparkGL`, it is a description with `target: "2d-array"` and `layerCount`, or `target: "cube"`. See [Texture Arrays and Cube Maps](#texture-arrays-and-cube-maps). Default: `undefined` (layer 0).
  
  - **`outputOrigin`** (`{ x?: number, y?: number }`)
    Position, in texels, of the top left corner of the region of `outputTexture` to write into. `x` and `y` default to `0`, they are relative to the level and layer selected by `outputMipLevel` and `outputLayer`, and they have to be multiples of the block size (4). The encoded texture has to fit inside the level. It cannot be combined with `generateMipmaps`. Requires `outputTexture`. See [Texture Atlases](#texture-atlases). Default: `undefined` (the whole level).

When any of `outputMipLevel`, `outputLayer` or `outputOrigin` is specified (even as `0`), `outputTexture` is required and always used: `encodeTexture` throws if the selected region does not fit, if there is no room for all the encoded mip levels, or if the format does not match.

**Returns:**

- **`Spark` (WebGPU)**: `Promise<GPUTexture>` - A promise resolving to the encoded WebGPU texture.
- **`SparkGL` (WebGL2)**: `Promise<Object>` - A promise resolving to an object with properties:
  - `texture` (`WebGLTexture`) - The compressed WebGL texture
  - `format` (`number`) - WebGL internal format constant
  - `sparkFormat` (`string`) - Human-readable *Spark* format name
  - `srgb` (`boolean`) - Whether the texture is encoded in an sRGB format
  - `width` (`number`) - Texture width
  - `height` (`number`) - Texture height
  - `mipmapCount` (`number`) - Number of mipmap levels
  - `byteLength` (`number`) - Number of bytes written by this call
  - `destroy()` - Deletes the WebGL texture. WebGL textures are not freed until they are garbage collected, so call it when you are done with the texture. It is the equivalent of `GPUTexture.destroy()`.

  The result always describes the whole texture. When writing into a caller-supplied `outputTexture`, `texture`, `width`, `height` and `mipmapCount` are those of the supplied texture, and the result can be passed back as `outputTexture` to a later call.

### `getSupportedFormats()`

Returns list of compression formats supported on the current device.

**Returns:** `string[]` - Array of format name strings

**Example:**

```js
const formats = spark.getSupportedFormats()
// ["bc7-rgba", "bc1-rgb", "etc2-rgb", ...]
```

### `isFormatSupported(format)`

Checks if a specific format is supported.

**Parameters:**

- `format` (`string | number`) - Format name or format constant

**Returns:** `boolean` - True if format is supported

**Example:**

```js
if (spark.isFormatSupported("bc7-rgba")) {
  // Use BC7
}
```

### `resolveFormat(options)`

Returns the format `encodeTexture` would produce for the given options, without encoding anything. Use it to allocate an `outputTexture` (for example a texture array or cube map) before the first encode.

**Parameters:** `format` (default `"rgb"`), `preferLowQuality` and `srgb`, as in `encodeTexture`.

**Returns:** `{ format, sparkFormat, srgb, blockSize }`

- `format` - WebGPU texture format string (`Spark`) or WebGL internal format enum (`SparkGL`), including the sRGB variant when requested
- `sparkFormat` (`string`) - *Spark* format name, e.g. `"bc1-rgb"`
- `srgb` (`boolean`) - Whether the sRGB variant was selected
- `blockSize` (`number`) - Bytes per 4x4 block

`Spark.resolveFormat` throws for `format: "auto"`, since that choice depends on the image contents. Use a channel mask such as `"rgb"` instead.

**Example:**

```js
const { format } = spark.resolveFormat({ format: "rgb", preferLowQuality: true })
const texture = device.createTexture({
  size: [w, h, 32],
  format,
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
})
```

### `freeTempResources()`

Frees cached temporary GPU resources when `cacheTempResources` option is enabled.

**Example:**

```js
// Encode multiple textures with caching
const spark = await Spark.create(device, { cacheTempResources: true })

for (const url of imageUrls) {
  await spark.encodeTexture(url, options)
}

// Free cached resources when done
spark.freeTempResources()
```

### `dispose()`

Destroys the `Spark` instance and all associated GPU resources.

For `SparkGL`, `dispose()` is asynchronous and resolves once any programs still being compiled have been deleted. Awaiting it is optional.

**Example:**

```js
spark.dispose()
```

---

## Format Selection

### Supported Formats

spark.js only offers a subset of the formats supported by *Spark*, but provides enough coverage for most use cases.

| Format    | Channels | Bytes/Block | Compression Ratio | Quality |
| --------- | -------- | ----------- | ----------------- | ------- |
| bc1-rgb   | RGB      | 8           | 8:1               | Low     |
| bc4-r     | R        | 8           | 2:1               | High    |
| bc5-rg    | RG       | 8           | 2:1               | High    |
| bc7-rgb   | RGB      | 16          | 4:1               | High    |
| bc7-rgba  | RGBA     | 16          | 4:1               | High    |
| etc2-rgb  | RGB      | 8           | 8:1               | Low     |
| eac-r     | R        | 8           | 2:1               | High    |
| eac-rg    | RG       | 16          | 2:1               | High    |
| astc-rgb  | RGB      | 16          | 4:1               | High    |
| astc-rgba | RGBA     | 16          | 4:1               | High    |

### Format Selection Strategies

#### 1. Explicit Format

```js
await spark.encodeTexture(image, { format: "bc7-rgba" })
```

#### 2. Channel Mask (Recommended)

```js
await spark.encodeTexture(image, { format: "rgba" }) // Auto-selects BC7/ASTC/ETC2
await spark.encodeTexture(image, { format: "rgb" }) // Auto-selects BC7/ASTC/BC1/ETC2
await spark.encodeTexture(image, { format: "rg" }) // Auto-selects BC5/EAC-RG
await spark.encodeTexture(image, { format: "r" }) // Auto-selects BC4/EAC-R
```

#### 3. Auto-Detection

```js
await spark.encodeTexture(image, { format: "auto" }) // Analyzes image
```

---

## Advanced Usage

### Preloading Formats

Precompile encoders for faster first-time encoding:

```js
// preload codecs for all supported formats
const spark = await Spark.create(device, { preload: true })

// preload codecs for specific formats
const spark = SparkGL.create(gl, { preload: ["rgb", "rg", "r"] })
```

### Resource Caching

Each `encodeTexture()` call needs a few temporary GPU resources: a copy of the source image (with mipmaps, if requested), an intermediate buffer or render target for the encoded blocks, and a readback buffer. By default these are allocated and freed on every call. When encoding many textures, enable `cacheTempResources` to keep them alive across calls:

```js
const spark = await Spark.create(device, { cacheTempResources: true })

const textures = await Promise.all(imageUrls.map(url => spark.encodeTexture(url, options)))
// Free cached resources
spark.freeTempResources()
```

Cached resources are allocated lazily, the first time an encode needs them, and are sized by that encode. The block-level resources (render targets and buffers) are reused by any encode that fits in them and reallocated by a larger one. The source texture is only reused by images of exactly the same size: the mipmap generator and the encoders read the whole texture, so a larger one would bleed the previous image into the edges and mipmaps of the new one. All cached resources are released by `freeTempResources()` or `dispose()`.

#### Sizing the cache

Because the cache only grows on demand, a sequence of encodes of increasing size (for example 64, 128, 256, 512) reallocates the block-level resources at every step. To avoid this, pass an object instead of `true` to control how the cached resources are allocated. Both fields are optional and behave the same in `Spark` and `SparkGL`:

```js
const spark = await Spark.create(device, {
  cacheTempResources: { minSize: 2048, allocateMipmaps: true }
})
```

- `minSize` (`number`, default: `0`) - Minimum width and height, in texels, that the block-level resources are allocated for. With `minSize: 512` the sequence above allocates them once, on the first encode. Encodes larger than `minSize` still grow the cache. The value is clamped to the device's maximum texture size. It does not apply to the source texture, for the reason given above.
- `allocateMipmaps` (`boolean`, default: `false`) - Allocate the cached source texture with a full mip chain even if the encode that triggers the allocation does not generate mipmaps. By default the chain is only allocated when the triggering encode requests mipmaps, so callers that never use mipmaps (for example tile renderers) don't pay for it. Callers that mix mipmapped and non-mipmapped encodes of the same size can set this to avoid a reallocation the first time mipmaps are requested.

Memory cost for `minSize = N` is roughly `(N/4)² × 16` bytes per block render target or output buffer, i.e. 16 MB for `N = 4096`. The source texture costs `width × height × 4` bytes (×4/3 with mipmaps) for the last encoded size.

### Progressive Loading

`outputTexture`, `outputMipLevel` and `mipmapCount` let several encodes fill one mip chain, so that a texture can be shown at low resolution first and refined in place, without swapping textures. For example, a viewer can encode a small preview into the lower levels of the final texture, sample only those levels while the full-resolution image loads, and then fill the top levels:

```js
// Allocate the final 4096² chain (spark generates mipmaps down to 4×4, i.e. 11 levels),
// then encode the 256² preview into its level 4.
const pyramid = device.createTexture({
  size: [4096, 4096],
  mipLevelCount: 11,
  format: "bc7-rgba-unorm-srgb",
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
})
await spark.encodeTexture(preview, { format: "bc7", srgb: true, mips: true, outputTexture: pyramid, outputMipLevel: 4 })
// ...render with the sampler's lodMinClamp at 4, then:
await spark.encodeTexture(fullImage, { format: "bc7", srgb: true, mips: true, outputTexture: pyramid, outputMipLevel: 0 })
```

With `SparkGL`, allocate the texture with `texStorage2D` and describe it the same way `encodeTexture` returns it:

```js
const outputTexture = { texture, width: 4096, height: 4096, mipmapCount: 11, format: gl.COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT }
await spark.encodeTexture(preview, { format: "bc7", srgb: true, mips: true, outputTexture, outputMipLevel: 4 })
```

The texture encoded at level `n` must have the size of that level (`max(1, width >> n)` × `max(1, height >> n)`), and the texture must have room for all the levels written below it. The second pass above re-encodes the lower levels from the full-resolution image, which gives a better chain than the preview; to write only the top levels instead, limit the chain with `mipmapCount: 4`. *Spark* never changes the sampler state of a texture it did not allocate, so `TEXTURE_BASE_LEVEL`, filters and wrap modes set by the caller are preserved.

The same options let a caller provide its own mipmaps. The first encode allocates the whole chain but, without `generateMipmaps`, writes only level 0; each following encode writes one level:

```js
const texture = await spark.encodeTexture(levels[0], { format: "bc7", mipmapCount: levels.length })
for (let level = 1; level < levels.length; level++) {
  await spark.encodeTexture(levels[level], { format: "bc7", outputTexture: texture, outputMipLevel: level })
}
```

Until they are written, the unencoded levels of a freshly allocated texture read as zero. (With `SparkGL`, pass the first result object as `outputTexture`.)

### Verbose Logging

Enable detailed logging for debugging:

```js
const spark = await Spark.create(device, { verbose: true })
// Logs encoding times, format selection, etc.
```

### Performance Profiling (WebGPU)

Use timestamp queries to measure GPU performance:

```js
const spark = await Spark.create(device, {
  useTimestampQueries: true,
  verbose: true
})
// GPU timings logged to console
```

## Texture Arrays and Cube Maps

`outputLayer` writes the encoded texture into one layer of a texture array, or one face of a cube map, leaving the other layers untouched. The texture must be allocated by the caller, with the size, mip count and format of the encode. Different layers can be updated at any time, in any order.

With `Spark`, pass a 2D `GPUTexture` with several layers and `COPY_DST` usage. A cube map is a 2D texture with 6 layers:

```js
const array = device.createTexture({
  size: [1024, 1024, 8],
  mipLevelCount: 11,
  format: "bc7-rgba-unorm",
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
})
await spark.encodeTexture(image, { format: "bc7", mips: true, outputTexture: array, outputLayer: 3 })
```

With `SparkGL`, WebGL cannot query the kind of a texture, so describe it with `target` (`"2d-array"` or `"cube"`) and, for arrays, `layerCount`:

```js
const texture = gl.createTexture()
gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture)
gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 11, gl.COMPRESSED_RGBA_BPTC_UNORM_EXT, 1024, 1024, 8)
const outputTexture = { texture, width: 1024, height: 1024, mipmapCount: 11, format: gl.COMPRESSED_RGBA_BPTC_UNORM_EXT, target: "2d-array", layerCount: 8 }
await spark.encodeTexture(image, { format: "bc7", mips: true, outputTexture, outputLayer: 3 })

// A cube map takes its faces as layers 0-5 (+X, -X, +Y, -Y, +Z, -Z).
const cube = { texture: cubeTexture, width: 512, height: 512, mipmapCount: 10, format, target: "cube" }
await spark.encodeTexture(posX, { format: "bc7", mips: true, outputTexture: cube, outputLayer: 0 })
```

Without `outputLayer`, a texture with more than one layer is never used as the output, since it cannot hold a 2D result. `outputLayer` can be combined with `outputMipLevel`, for example to load low-resolution versions of all the layers first.

## Texture Atlases

To update a region of a compressed texture atlas with encoded texture data you can use the `outputOrigin` attribute to indicate the coordinates of the rectangle to update. This can be used, for example, to fill cache pages of a virtual texture. The caller must allocate the atlas with the format returned by [`resolveFormat`](#resolveformatoptions). The origin has to be a multiple of 4, and `generateMipmaps` must be set to `false`.

With `Spark`, pass a `GPUTexture` with `COPY_DST` usage:

```js
const atlas = device.createTexture({
  size: [4096, 4096],
  format: spark.resolveFormat({ format: "rgb" }).format,
  usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
})
// Encode a 128x128 page into the slot at column 3, row 1.
await spark.encodeTexture(page, { format: "rgb", outputTexture: atlas, outputOrigin: { x: 3 * 128, y: 1 * 128 } })
```

With `SparkGL`, describe the texture with its size and format:

```js
const outputTexture = { texture: atlas, width: 4096, height: 4096, mipmapCount: 1, format: glFormat }
await spark.encodeTexture(page, { format: "rgb", outputTexture, outputOrigin: { x: 384, y: 128 } })
```

The rectangles can be updated at any time, in any order. `outputOrigin` can be combined with `outputLayer`, to fill an atlas stored in a texture array.

To give the atlas mip levels, write the levels yourself, as in [Progressive Loading](#progressive-loading): create the atlas with the mip chain, and encode a tile once per level with `outputMipLevel`. The origin is in texels of that level, so it is the origin of the tile in the atlas divided by two for every level, and it has to stay a multiple of 4. A 128x128 page at a multiple of 128 can have levels down to 4x4:

```js
// `pages[level]` is the page downsampled to (128 >> level) texels per side.
for (let level = 0; level < 6; level++) {
  await spark.encodeTexture(pages[level], {
    format: "rgb",
    outputTexture: atlas,
    outputMipLevel: level,
    outputOrigin: { x: slotX >> level, y: slotY >> level }
  })
}
```

Filtering the lower levels of an atlas blends neighboring pages, so pages usually need a border, or only the level that matches the page should be sampled.

---

## three.js Integration

spark.js works with [three.js](https://threejs.org/) in two ways: `SparkExternalTexture` (`@ludicon/spark.js/three`) wraps textures encoded by *Spark* so that three.js can render them, and the glTF helpers (`@ludicon/spark.js/three-gltf`) compress the textures of glTF models as they load. `three` is an optional peer dependency (`>=0.182.0`), only needed for these modules.

Both backends are supported: `WebGPURenderer` with `Spark`, and `WebGLRenderer` with `SparkGL`. The encoder has to use the same device or context as the renderer, since the textures it produces are used directly by the renderer.

### Sharing the device or context

With WebGPU, create the device yourself with the features *Spark* needs, and hand it to the renderer:

```js
import * as THREE from "three/webgpu"
import { Spark } from "@ludicon/spark.js"

const adapter = await navigator.gpu.requestAdapter()
const device = await adapter.requestDevice({ requiredFeatures: Spark.getRequiredFeatures(adapter) })

const canvas = document.createElement("canvas")
const context = canvas.getContext("webgpu")
const renderer = new THREE.WebGPURenderer({ canvas, device, context })
await renderer.init()

const spark = await Spark.create(device)
```

With WebGL, `SparkGL` takes the renderer's context:

```js
import * as THREE from "three"
import { SparkGL } from "@ludicon/spark.js"

const renderer = new THREE.WebGLRenderer({ canvas })
const spark = SparkGL.create(renderer.getContext(), { cacheTempResources: true })
```

`SparkGL` restores the GL state it changes, so it can share the renderer's context.

### `SparkExternalTexture`

```js
import { SparkExternalTexture } from "@ludicon/spark.js/three"

const result = await spark.encodeTexture(url, { srgb: true, flipY: true, mips: true })
const map = new SparkExternalTexture(result)

const material = new THREE.MeshBasicMaterial({ map })
```

Wrap modes default to clamp-to-edge. With `WebGLRenderer`, three.js ignores `wrapS` and `wrapT` on external textures, so you must choose the mode when encoding, for example with `wrap: "repeat"` for a tiling texture. With `WebGPURenderer` three.js creates the sampler, so set `wrapS` and `wrapT` as usual, and pass `wrap` to the encoder too so that mipmaps are generated accordingly.

#### `new SparkExternalTexture(result)`

A subclass of `THREE.ExternalTexture`. Pass it the value returned by `encodeTexture` as is: a `GPUTexture` for `Spark`, or the result object for `SparkGL`. The constructor takes the GPU texture out of the result, so the code is the same for both backends. `result` can be omitted (or `null`) to create an empty texture.

- **`result`**
  The encode result that the texture holds a reference to. It is `null` after the texture is disposed.
- **`dispose()`**
  Releases the reference. The GPU texture is destroyed when the last texture that references it is disposed.
- **`copy(source)`** / **`clone()`**
  The copy shares the GPU texture of the source and holds its own reference.

#### Lifetime

three.js does not manage the GPU resources behind an `ExternalTexture`. `SparkExternalTexture` takes care of all that. It counts the references to each encode result, and destroys the texture (`GPUTexture.destroy()`, or `deleteTexture` for `SparkGL`) when the last texture that holds it is disposed. Disposing the same texture twice is harmless, and releases a single reference.

The `dispose` event that three.js listens to is dispatched only by the texture that releases the last reference. Until then the renderer keeps its own resources for the texture (the sampler, for instance), and the shared GPU texture remains valid for the textures that are still in use. As a consequence, `renderer.info.memory.textures` does not decrease when one of several clones is disposed.

So, to release a texture, dispose it, the same as any other three.js texture:

```js
map.dispose()
```

Textures that you encode and don't wrap, such as the cube map or array described below, are yours to release.

#### Textures that Spark does not allocate

A texture array or cube map is allocated by the caller and filled with `outputTexture` and `outputLayer` (see [Texture Arrays and Cube Maps](#texture-arrays-and-cube-maps)). There is no encode result to wrap, since the texture is not the result of a single `encodeTexture` call. Release it with a `dispose` listener on the three.js texture that uses it:

```js
// WebGPU: a CubeTexture marked as external, that points to the GPUTexture.
const envMap = new THREE.CubeTexture()
envMap.isExternalTexture = true
envMap.sourceTexture = cubeTexture
envMap.addEventListener("dispose", () => cubeTexture.destroy())

// WebGL: a CubeTexture whose WebGL texture is assigned to the renderer's properties.
const envMap = new THREE.CubeTexture()
renderer.properties.get(envMap).__webglTexture = cube.texture
envMap.addEventListener("dispose", () => gl.deleteTexture(cube.texture))
```

See the [env map examples](https://github.com/Ludicon/spark.js/blob/main/examples/three-envmap.html) for complete code.

#### Things to keep in mind

- **Orientation.** The examples pass `flipY: true` so the image appears upright on a quad with three.js UVs. The glTF helpers don't flip, since glTF uses its own UV convention.
- **Color space.** Choose it when you encode: `srgb: true` for color data, the default for data textures.
- **Mipmaps.** Generate them at encode time with `mips: true`, as the encoded texture is used as is.
- **Memory accounting.** `SparkGL` reports the encoded size as `result.byteLength`. The glTF helpers keep it in `texture.userData.byteLength`, which is useful if you track GPU memory.
- **Reusing textures.** Each encode creates a new GPU texture. If the same image is used by several materials, wrap the result once and share the `SparkExternalTexture` (or clone it) instead of encoding it again.

### Loading glTF models

`registerSparkLoader` makes a `GLTFLoader` encode its textures with Spark in place of the stock image path:

```js
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { registerSparkLoader } from "@ludicon/spark.js/three-gltf"

const loader = new GLTFLoader()
registerSparkLoader(loader, spark, { mips: true })

const gltf = await loader.loadAsync("model.glb")
scene.add(gltf.scene)
```

Textures are encoded with the `wrapS` mode of their glTF sampler, which also applies to the edges of the generated mipmaps. `wrapT` is assumed to be the same: a warning is printed once if it is not, and in WebGL its value is ignored. Textures that share an image also share the GPU texture, so they get the wrap mode of the first one that is loaded.

The textures it creates are `SparkExternalTexture` objects, so the GPU memory is released when the textures are disposed. three.js does not dispose the textures of a model for you, so traverse the scene when you are done with it:

```js
function disposeScene(root) {
  root.traverse(object => {
    if (!object.isMesh) return
    object.geometry.dispose()
    const materials = Array.isArray(object.material) ? object.material : [object.material]
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value?.isTexture) value.dispose()
      }
      material.dispose()
    }
  })
}
```
