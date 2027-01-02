import shaders from "./shaders/wgsl-shaders.js"
import {
  assert,
  loadImage,
  loadImageFromBlob,
  getSafariVersion,
  getFirefoxVersion,
  parseCacheTempResources,
  resolveOutputTexture,
  resolveMipmapCount,
  fullMipmapCount,
  resolveChannelCount,
  CHANNEL_MASKS,
  isUncompressedRequest,
  withoutCodecs,
  resolveUncompressedHDR,
  SparkFormat
} from "./utils.js"
import { showDefaultAttribution } from "./attribution.js"

const SparkFormatName = [
  /* 0  */ "astc-4x4-rgb", // ASTC_4x4_RGB
  /* 1  */ "astc-4x4-rgba", // ASTC_4x4_RGBA
  /* 2  */ "astc-4x4-hdr-rgb", // ASTC_4x4_HDR_RGB
  /* 3  */ "eac-r", // EAC_R
  /* 4  */ "eac-rg", // EAC_RG
  /* 5  */ "etc2-rgb", // ETC2_RGB
  /* 6  */ "bc1-rgb", // BC1_RGB
  /* 7  */ "bc4-r", // BC4_R
  /* 8  */ "bc5-rg", // BC5_RG
  /* 9  */ "bc6h-rgb", // BC6H_RGB
  /* 10 */ "bc7-rgb", // BC7_RGB
  /* 11 */ "bc7-rgba" // BC7_RGBA
]

const SparkShaderFiles = [
  /* 0  */ "spark_astc_rgb.wgsl", // ASTC_4x4_RGB
  /* 1  */ "spark_astc_rgba.wgsl", // ASTC_4x4_RGBA
  /* 2  */ "spark_astc_hdr_rgb.wgsl", // ASTC_4x4_HDR_RGB
  /* 3  */ "spark_eac_r.wgsl", // EAC_R
  /* 4  */ "spark_eac_rg.wgsl", // EAC_RG
  /* 5  */ "spark_etc2_rgb.wgsl", // ETC2_RGB
  /* 6  */ "spark_bc1_rgb.wgsl", // BC1_RGB
  /* 7  */ "spark_bc4_r.wgsl", // BC4_R
  /* 8  */ "spark_bc5_rg.wgsl", // BC5_RG
  /* 9  */ "spark_bc6h_rgb.wgsl", // BC6H_RGB
  /* 10 */ "spark_bc7_rgb.wgsl", // BC7_RGB
  /* 11 */ "spark_bc7_rgba.wgsl" // BC7_RGBA
]

const SparkBlockSize = [
  /* 0  */ 16, // ASTC_4x4_RGB
  /* 1  */ 16, // ASTC_4x4_RGBA
  /* 2  */ 16, // ASTC_4x4_HDR_RGB
  /* 3  */ 8, // EAC_R
  /* 4  */ 16, // EAC_RG
  /* 5  */ 8, // ETC2_RGB
  /* 6  */ 8, // BC1_RGB
  /* 7  */ 8, // BC4_R
  /* 8  */ 16, // BC5_RG
  /* 9  */ 16, // BC6H_RGB
  /* 10 */ 16, // BC7_RGB
  /* 11 */ 16 // BC7_RGBA
]

const ColorMode = {
  Linear: 0,
  sRGB: 1,
  Alpha: 2,
  Normal: 4,
  // Set when the fragment-shader mipmap path must apply sRGB conversion in shader
  // instead of relying on rgba8unorm-srgb view formats (which are forbidden in compat mode).
  sRGBManual: 8
}

const SparkFormatMap = Object.freeze({
  "astc-4x4-rgb": SparkFormat.ASTC_4x4_RGB,
  "astc-4x4-rgba": SparkFormat.ASTC_4x4_RGBA,
  "eac-r": SparkFormat.EAC_R,
  "eac-rg": SparkFormat.EAC_RG,
  "etc2-rgb": SparkFormat.ETC2_RGB,
  "bc1-rgb": SparkFormat.BC1_RGB,
  "bc4-r": SparkFormat.BC4_R,
  "bc5-rg": SparkFormat.BC5_RG,
  "bc7-rgb": SparkFormat.BC7_RGB,
  "bc7-rgba": SparkFormat.BC7_RGBA,
  "bc6h-rgb": SparkFormat.BC6H_RGB,
  "astc-4x4-hdr-rgb": SparkFormat.ASTC_4x4_HDR_RGB,

  // aliases:
  "astc-rgb": SparkFormat.ASTC_4x4_RGB,
  "astc-rgba": SparkFormat.ASTC_4x4_RGBA,
  "astc-hdr-rgb": SparkFormat.ASTC_4x4_HDR_RGB,

  // webgpu aliases:
  "bc1-rgba-unorm": SparkFormat.BC1_RGB,
  "bc1-rgba-unorm-srgb": SparkFormat.BC1_RGB,
  "bc4-r-unorm": SparkFormat.BC4_R,
  "bc5-rg-unorm": SparkFormat.BC5_RG,
  "bc7-rgba-unorm": SparkFormat.BC7_RGBA,
  "bc7-rgba-unorm-srgb": SparkFormat.BC7_RGBA,
  "bc6h-rgb-ufloat": SparkFormat.BC6H_RGB,
  "etc2-rgb8unorm": SparkFormat.ETC2_RGB,
  "etc2-rgb8unorm-srgb": SparkFormat.ETC2_RGB,
  "eac-r11unorm": SparkFormat.EAC_R,
  "eac-rg11unorm": SparkFormat.EAC_RG,
  "astc-4x4-unorm": SparkFormat.ASTC_4x4_RGBA,
  "astc-4x4-unorm-srgb": SparkFormat.ASTC_4x4_RGBA,
  "astc-4x4-ufloat": SparkFormat.ASTC_4x4_HDR_RGB
})

const SparkWebGPUFormats = [
  /* 0  */ "astc-4x4-unorm", // ASTC_4x4_RGB
  /* 1  */ "astc-4x4-unorm", // ASTC_4x4_RGBA
  /* 2  */ "astc-4x4-unorm", // ASTC_4x4_HDR_RGB
  /* 3  */ "eac-r11unorm", // EAC_R
  /* 4  */ "eac-rg11unorm", // EAC_RG
  /* 5  */ "etc2-rgb8unorm", // ETC2_RGB
  /* 6  */ "bc1-rgba-unorm", // BC1_RGB
  /* 7  */ "bc4-r-unorm", // BC4_R
  /* 8  */ "bc5-rg-unorm", // BC5_RG
  /* 9  */ "bc6h-rgb-ufloat", // BC6H_RGB
  /* 10 */ "bc7-rgba-unorm", // BC7_RGB
  /* 11 */ "bc7-rgba-unorm" // BC7_RGBA
]

const SparkFormatIsRGB = [
  /* 0  */ true, // ASTC_4x4_RGB
  /* 1  */ true, // ASTC_4x4_RGBA
  /* 2  */ false, // ASTC_4x4_HDR_RGB (HDR, no sRGB)
  /* 3  */ false, // EAC_R
  /* 4  */ false, // EAC_RG
  /* 5  */ true, // ETC2_RGB
  /* 6  */ true, // BC1_RGB
  /* 7  */ false, // BC4_R
  /* 8  */ false, // BC5_RG
  /* 9  */ false, // BC6H_RGB (HDR, no sRGB)
  /* 10 */ true, // BC7_RGB
  /* 11 */ true // BC7_RGBA
]

// Output formats when `compress` is false. There is no three channel format, so rgb is stored as rgba.
const UncompressedFormats = [null, "r8unorm", "rg8unorm", "rgba8unorm", "rgba8unorm"]
const UncompressedFormatName = [null, "r8", "rg8", "rgba8", "rgba8"]

function uncompressedFormat(options, channels) {
  const { hdr, packed } = resolveUncompressedHDR(options, channels)
  if (hdr) {
    const format = packed ? "rgb9e5ufloat" : "rgba16float"
    return { format, sparkFormat: packed ? "rgb9e5" : "rgba16f", hdr, packed, srgb: false, texelSize: packed ? 4 : 8 }
  }
  const srgb = channels >= 3 && Boolean(options.srgb || options.format?.endsWith("srgb"))
  const format = UncompressedFormats[channels] + (srgb ? "-srgb" : "")
  return { format, sparkFormat: UncompressedFormatName[channels], hdr, packed, srgb, texelSize: channels == 3 ? 4 : channels }
}

const baseFormat = format => format.replace(/-srgb$/, "")

function isFormatRGB(format) {
  return SparkFormatIsRGB[format]
}
function isFormatHDR(format) {
  return format == SparkFormat.BC6H_RGB || format == SparkFormat.ASTC_4x4_HDR_RGB
}
function isFormatAlpha(format) {
  return format == SparkFormat.ASTC_4x4_RGBA || format == SparkFormat.BC7_RGBA
}

function isWebGPU(device) {
  return typeof GPUDevice != "undefined" && device instanceof GPUDevice
}

// https://stackoverflow.com/a/9039885/1314762
function isIOS() {
  return (
    ["iPad Simulator", "iPhone Simulator", "iPod Simulator", "iPad", "iPhone", "iPod"].includes(navigator.platform) ||
    // iPad on iOS 13 detection
    (navigator.userAgent.includes("Mac") && "ontouchend" in document)
  )
}

function detectWebGPUFormats(device) {
  const supportedFormats = new Set()

  const formatMap = {
    "texture-compression-bc": [
      SparkFormat.BC1_RGB,
      SparkFormat.BC4_R,
      SparkFormat.BC5_RG,
      SparkFormat.BC7_RGB,
      SparkFormat.BC7_RGBA,
      SparkFormat.BC6H_RGB
    ],
    "texture-compression-etc2": [SparkFormat.ETC2_RGB, SparkFormat.EAC_R, SparkFormat.EAC_RG],
    "texture-compression-astc": [SparkFormat.ASTC_4x4_RGB, SparkFormat.ASTC_4x4_RGBA],
    // This is not an official WebGPU feature yet. See: https://github.com/gpuweb/gpuweb/pull/11154
    "texture-compression-astc-hdr": [SparkFormat.ASTC_4x4_HDR_RGB]
  }

  for (const [feature, formats] of Object.entries(formatMap)) {
    if (device.features.has(feature)) {
      for (const format of formats) {
        supportedFormats.add(format)
      }
    }
  }

  return supportedFormats
}

function imageToByteArray(image) {
  const width = image.displayWidth ?? image.width
  const height = image.displayHeight ?? image.height

  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext("2d")
  ctx.drawImage(image, 0, 0)

  const imageData = ctx.getImageData(0, 0, width, height)
  return new Uint8Array(imageData.data.buffer)
}

// This is prescribed by WebGPU.
const BYTES_PER_ROW_ALIGNMENT = 256

// The uniform buffer holds one Params slot per mip level so that all levels of an encode can
// be recorded before the command buffer is submitted. Slots are spaced by the device's
// minUniformBufferOffsetAlignment; Params itself is 8 bytes.
const UNIFORM_SLOT_SIZE = 8
const UNIFORM_SLOT_COUNT = 17 // Enough for a 16384x16384 texture with a full mip chain, plus the blit slot.
const BLIT_UNIFORM_SLOT = 16

// Let's not waste time generating mips below this size:
// Lay out `levelCount` mip levels of a w x h texture in the output buffer.
function computeMipmapLayout(w, h, blockSize, levelCount) {
  let mipmapCount = 0
  let offset = 0
  const bufferRanges = []

  do {
    const bw = Math.ceil(w / 4)
    const bh = Math.ceil(h / 4)
    const bytesPerRow = Math.ceil((bw * blockSize) / BYTES_PER_ROW_ALIGNMENT) * BYTES_PER_ROW_ALIGNMENT
    const alignedSize = bh * bytesPerRow

    mipmapCount++

    bufferRanges.push({ offset, alignedSize, w, h, bw, bh, bytesPerRow })

    offset += alignedSize

    w = Math.max(1, Math.floor(w / 2))
    h = Math.max(1, Math.floor(h / 2))
  } while (mipmapCount < levelCount)

  return { mipmapCount, outputSize: offset, bufferRanges }
}

class Spark {
  #device
  #supportedFormats
  #codecs
  #supportsFloat16
  #useFragmentShader = false
  #compatibilityMode = false
  #supportsUnalignedTextures = false
  #pipelines = []
  #mipmapPipeline
  #sharpMipmapPipeline
  #resizePipeline
  #flipYPipeline
  #hdrUtilPipelines = null // rgba16float variants: { mipmap, resize, flipY }, created on first HDR encode
  #detectChannelCountPipeline
  #utilsModule
  #blitPipelines = new Map()
  #packPipeline = null // Promise, created on the first rgb9e5 encode.

  #defaultSampler
  #wrapSamplers // Samplers used by the sharp mipmap filter, indexed by wrap mode.
  #uniformBuffer
  #uniformSlotStride = 256
  #querySet
  #queryBuffer
  #queryReadbackBuffer

  #cacheTempResources = false
  #cacheMinSize = 0 // Minimum width/height cached resources are allocated for
  #cacheAllocateMipmaps = false // Allocate a full mip chain for cached resources
  #cachedInputTexture = null
  #cachedTmpTexture = null
  #cachedOutputBuffer = null

  #encodeCounter = 0
  #verbose = false

  /**
   * Initialize the encoder by detecting available compression formats.
   * @param {GPUDevice} device - WebGPU device.
   * @param {Object} options - Encoder options.
   * @param {boolean} options.preload - Whether to preload all encoder pipelines (false by default).
   * @param {boolean} options.codecs - Whether the Spark codecs can be used (true by default). When false, textures are
   *   never compressed, no codec is loaded, and the attribution is not displayed.
   * @param {boolean} options.attribution - Whether to display the "Powered by spark.js" link in the page (true by default,
   *   unless `codecs` is false).
   * @param {boolean|{minSize?: number, allocateMipmaps?: boolean}} options.cacheTempResources - Whether to cache temporary resources for reuse across encodeTexture calls (false by default). An object enables caching and hints how cached resources are allocated.
   * @param {boolean} options.verbose - Whether to enable verbose logging (false by default).
   * @returns {Promise<void>} Resolves when initialization is complete.
   */
  static async create(device, options = {}) {
    const instance = new Spark()
    await instance.#init(
      device,
      options.preload ?? false,
      options.useTimestampQueries ?? false,
      options.verbose ?? false,
      options.cacheTempResources ?? false,
      options.codecs ?? true
    )
    if (options.attribution ?? options.codecs !== false) showDefaultAttribution()
    return instance
  }

  dispose() {
    // Pipelines and samplers are not destroyable in WebGPU; drop references and let GC reclaim them.
    this.#pipelines = []
    this.#blitPipelines.clear()
    this.#packPipeline = null

    this.#uniformBuffer.destroy()
    if (this.#querySet) {
      this.#querySet.destroy()
      this.#queryBuffer.destroy()
      this.#queryReadbackBuffer.destroy()
    }

    this.freeTempResources()
  }

  #log(...args) {
    if (this.#verbose) {
      console.log(...args)
    }
  }

  #time(label) {
    if (this.#verbose) {
      console.time(label)
    }
  }

  #timeEnd(label) {
    if (this.#verbose) {
      console.timeEnd(label)
    }
  }

  /**
   * Free cached temporary resources used by encodeTexture.
   * Call this when you're done encoding textures to free up GPU memory.
   */
  freeTempResources() {
    if (this.#cachedInputTexture) {
      this.#cachedInputTexture.destroy()
      this.#cachedInputTexture = null
    }

    if (this.#cachedTmpTexture) {
      this.#cachedTmpTexture.destroy()
      this.#cachedTmpTexture = null
    }

    if (this.#cachedOutputBuffer) {
      this.#cachedOutputBuffer.destroy()
      this.#cachedOutputBuffer = null
    }
  }

  /**
   * Returns a list of supported texture compression format names.
   *
   * This function checks a predefined list of common GPU compression formats
   * (ASTC, ETC2, EAC, BCn) and filters it based on the formats actually supported
   * by the current device as determined by `Spark.supportedFormats`.
   *
   * @returns {string[]} An array of format names (e.g., "bc1-rgb", "astc-4x4-rgba") that are supported on the current device.
   *
   * @example
   * const spark = await Spark.create(device);
   * const formats = spark.getSupportedFormats();
   * console.log("Supported formats:", formats);
   */
  getSupportedFormats() {
    return Array.from(this.#supportedFormats)
      .map(format => SparkFormatName[format])
      .filter(Boolean)
  }

  /**
   * Returns whether the given format is supported on the current device.
   *
   * @param {string} format
   * @returns {boolean} `true` if the format is supported, `false` otherwise.
   */
  isFormatSupported(format) {
    const sparkFormat = typeof format === "string" ? SparkFormatMap[format] : format
    return this.#supportedFormats.has(sparkFormat)
  }

  /**
   * Returns the format that `encodeTexture` would produce for the given options, without encoding anything.
   *
   * Use it to allocate an `outputTexture` (such as a texture array or cube map) before the first encode.
   * Accepts the same `format`, `preferLowQuality` and `srgb` options as `encodeTexture`.
   *
   * `format: "auto"` is not supported, because it depends on the contents of the image. Request a
   * channel mask such as `"rgb"` or `"rgba"` instead.
   *
   * @param {Object} [options]
   * @param {string} [options.format="rgb"]
   * @param {boolean} [options.preferLowQuality=false]
   * @param {boolean} [options.srgb=false]
   * @param {boolean} [options.hdr=false] Select an HDR format (BC6H or ASTC HDR) instead of an LDR one.
   * @returns {{format: string, sparkFormat: string, srgb: boolean, blockSize: number}}
   *          The WebGPU texture format, the Spark format name, whether it is sRGB, and the bytes per 4x4 block.
   *
   * @example
   * const { format } = spark.resolveFormat({ format: "rgb", preferLowQuality: true })
   * const texture = device.createTexture({ size: [w, h, 32], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
   */
  resolveFormat(options = {}) {
    assert(this.#device, "Spark is not initialized")
    if (!this.#codecs) options = withoutCodecs(options)
    const formatOption = options.format ?? "rgb"
    if (formatOption == "auto") {
      throw new Error('resolveFormat does not support format "auto"; specify a channel mask such as "rgb" instead.')
    }
    if (isUncompressedRequest(options)) {
      const channels = resolveChannelCount(formatOption, SparkFormatMap)
      if (channels === undefined) {
        throw new Error(`Unsupported format: ${formatOption}`)
      }
      const { format, sparkFormat, srgb, texelSize } = uncompressedFormat(options, channels)
      return { format, sparkFormat, srgb, blockSize: 16 * texelSize }
    }
    const format = this.#getPreferredFormat(formatOption, options.preferLowQuality, !!options.hdr)
    if (format === undefined) {
      throw new Error(options.hdr || formatOption == "hdr" ? `Unsupported HDR format: ${formatOption}` : `Unsupported format: ${formatOption}`)
    }
    const srgb = !!((options.srgb || formatOption.endsWith("srgb")) && isFormatRGB(format))
    return {
      format: SparkWebGPUFormats[format] + (srgb ? "-srgb" : ""),
      sparkFormat: SparkFormatName[format],
      srgb,
      blockSize: SparkBlockSize[format]
    }
  }

  /**
   * Determines the set of WebGPU features to request when initializing the device.
   *
   * This function inspects the given `adapter` to see which texture compression and shader
   * features are available, and returns a list of those that are both supported and safe to enable.
   *
   * @param {GPUAdapter} adapter - The WebGPU adapter returned from `navigator.gpu.requestAdapter()`.
   * @returns {string[]} An array of WebGPU feature names to request during `adapter.requestDevice()`.
   *
   * @example
   * // Create device using the features required by spark.js
   * const adapter = await navigator.gpu.requestAdapter()
   * const requiredFeatures = Spark.getRequiredFeatures(adapter)
   * const device = await adapter.requestDevice({ requiredFeatures })
   *
   * // Create spark object for the given device.
   * const spark = Spark.create(device)
   */
  static getRequiredFeatures(adapter) {
    const features = []

    const IOS = isIOS()

    // BC1 through BC5 and BC6H/BC7 are grouped under "texture-compression-bc"
    // Support for BC formats in Safari/iOS was broken, so we avoid them until the bug is fixed:
    // https://bugs.webkit.org/show_bug.cgi?id=295566
    // https://github.com/WebKit/WebKit/pull/47725
    if (!IOS && adapter.features.has("texture-compression-bc")) {
      features.push("texture-compression-bc")
    }

    // ETC1/ETC2 formats
    if (adapter.features.has("texture-compression-etc2")) {
      features.push("texture-compression-etc2")
    }

    // ASTC formats
    if (adapter.features.has("texture-compression-astc")) {
      features.push("texture-compression-astc")
    }

    // ASTC HDR profile, for the astc-4x4-hdr-rgb format. No browser reports it yet: https://github.com/gpuweb/gpuweb/pull/11154
    if (adapter.features.has("texture-compression-astc-hdr")) {
      features.push("texture-compression-astc-hdr")
    }

    // Request f16 support.
    if (adapter.features.has("shader-f16")) {
      features.push("shader-f16")
    }

    // Request timestamp-query support.
    if (adapter.features.has("timestamp-query")) {
      features.push("timestamp-query")
    }

    // Request texture-compression-unaligned support.
    if (adapter.features.has("texture-compression-unaligned")) {
      features.push("texture-compression-unaligned")
    }

    return features
  }

  /**
   * Try to determine the best compression options automatically. Do not use this in production, this is
   * for the convenience of the spark.js image viewer only.
   *
   * @param {string | HTMLImageElement | ImageBitmap | GPUTexture} source - Image input.
   * @param {Object} options - Encoding options.
   * @returns {Object} - Recommended encoding options with an explicit encoding format.
   */
  async selectPreferredOptions(source, options = {}) {
    // Only load the image if the format has not been specified by the user.
    if (options.format == undefined || options.format == "auto") {
      const direct =
        source instanceof Image ||
        source instanceof ImageBitmap ||
        source instanceof HTMLCanvasElement ||
        (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas) ||
        (typeof VideoFrame !== "undefined" && source instanceof VideoFrame) ||
        source instanceof GPUTexture
      const image = direct ? source : source instanceof Blob ? await loadImageFromBlob(source) : await loadImage(source)

      try {
        // Floating point textures are assumed to hold HDR data.
        if (image instanceof GPUTexture && /float$/.test(image.format) && !image.format.startsWith("depth")) {
          options.hdr = true
        }

        options.format = "auto"
        let format
        if (!this.#codecs || options.compress === false) {
          const channels = await this.#resolveUncompressedChannelCount(options, image)
          options.format = CHANNEL_MASKS[channels]
        } else {
          format = await this.#getBestMatchingFormat(options, image)
          options.format = SparkFormatName[format]
        }

        // Set srgb flag automatically.
        if (image instanceof GPUTexture) {
          if (image.format.endsWith("-srgb")) options.srgb = true
        }

        if (options.format == "rg" || format == SparkFormat.EAC_RG || format == SparkFormat.BC5_RG) {
          // Assume it's a normal map.
          options.normal = true
        }
      } finally {
        if (!direct) image.close?.()
      }
    }

    return options
  }

  /**
   * Load an image and encode it to a compressed GPU texture.
   *
   * @param {string | HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas | VideoFrame | GPUTexture} source
   *        The image to encode. Can be a GPUTexture, URL, DOM image, ImageBitmap,
   *        HTMLCanvasElement, OffscreenCanvas, or VideoFrame.
   *
   * @param {Object} [options] - Optional configuration for encoding.
   *
   * @param {string} [options.format="rgb"]
   *        Desired block compression format. Can be specified in several ways:
   *          - A channel mask indicating the number of channels in your input:
   *            "rgba", "rgb", "rg", or "r". The actual GPU format is selected
   *            based on device capabilities.
   *          - An explicit WebGPU BC, ETC, or ASTC format name, or an abbreviated
   *            form such as "bc7" or "astc". Note: only 4x4 LDR formats are supported.
   *          - "auto" to analyze the input texture and detect the required channels.
   *            This has some overhead, so specifying a format explicitly is preferred.
   *
   * @param {boolean} [options.compress=true]
   *        Set to false to skip the Spark codecs and produce an uncompressed r8unorm, rg8unorm or
   *        rgba8unorm texture, according to the channels of `format`. The image is not resized, and
   *        generated mip chains go down to 1x1.
   *
   * @param {boolean} [options.mips=false] | [options.generateMipmaps=false]
   *        Whether to generate mipmaps.
   *
   * @param {number} [options.mipmapCount]
   *        Number of mip levels of the output texture. Defaults to the full chain down to 4x4
   *        with mips, or 1 without. An explicit count is clamped to the chain down to 1x1.
   *        Without mips only level 0 is encoded, leaving the other levels for later encodes
   *        with outputTexture / outputMipLevel.
   *
   * @param {string} [options.mipmapFilter="sharp"]
   *        The filter to use for mipmap generation. Can be "box" for a simple box filter,
   *        or "sharp" for a higher-quality 4-tap filter with sharpening properties.
   *
   * @param {string} [options.wrap="clamp"]
   *        How the "sharp" mipmap filter treats the edges of the image: "clamp", "repeat" or "mirror".
   *
   * @param {number[]} [options.mipsAlphaScale]
   *        Optional array of alpha scale values to apply to each generated mipmap level.
   *        The array should contain one value per mipmap level (starting with mip level 1,
   *        since level 0 is the base image). Each value multiplies the alpha channel of
   *        the corresponding mipmap level.
   *
   * @param {boolean} [options.srgb=false]
   *        Whether to encode the image in an sRGB format. Also affects mipmap generation.
   *        The `srgb` mode can also be inferred from the `format`.
   *
   * @param {boolean} [options.hdr=false]
   *        Encode the image in an HDR format: BC6H or ASTC 4x4 HDR, depending on device
   *        support. Only RGB is supported, the alpha channel is ignored, and `srgb` has no effect.
   *        Use it with floating point source textures (e.g. rgba16float). The "hdr" format and explicit "bc6h-rgb"
   *        and "astc-4x4-hdr-rgb" formats imply `hdr`. Mipmaps are generated in rgba16float with a box filter.
   *        Resizing, flipping, or generating mipmaps of rgba32float sources requires "float32-filterable".
   *
   * @param {boolean} [options.normal=false]
   *        Interpret the image as a normal map. Affects automatic format selection,
   *        favoring "bc5" and "eac-rg" formats.
   *
   * @param {boolean} [options.flipY=false]
   *        Whether to vertically flip the image before encoding.
   *
   * @param {GPUTexture} [options.outputTexture]
   *        An existing texture to write the encoded data into, instead of allocating a new one.
   *        It must be created with the compressed format that the options select. Call
   *        resolveFormat with the same options to find out which format that is.
   *
   * @param {number} [options.outputMipLevel]
   *        Mip level of outputTexture to write into. Requires outputTexture.
   *
   * @param {number} [options.outputLayer]
   *        Array layer of outputTexture to write into, for texture arrays and cube maps (faces
   *        in the order +X, -X, +Y, -Y, +Z, -Z). Requires outputTexture.
   *
   * @param {{x?: number, y?: number}} [options.outputOrigin]
   *        Position in texels, in the selected level, of the region of outputTexture to write
   *        into. Multiple of 4. Requires outputTexture.
   *
   * @returns {Promise<GPUTexture>} A promise resolving to the encoded GPU texture.
   */
  async encodeTexture(source, options = {}) {
    assert(this.#device, "Spark is not initialized")
    if (!this.#codecs) options = withoutCodecs(options)

    const isVideoFrame = typeof VideoFrame !== "undefined" && source instanceof VideoFrame

    // Anything we don't recognize as a directly-usable source (URL strings, etc.) is fed
    // through loadImage. We recurse so we own the returned image and can close it;
    // loadImage may return a VideoFrame on Firefox.
    const isDirectSource =
      source instanceof Image ||
      source instanceof ImageBitmap ||
      source instanceof HTMLCanvasElement ||
      (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas) ||
      isVideoFrame ||
      source instanceof GPUTexture

    if (!isDirectSource) {
      const loaded = source instanceof Blob ? await loadImageFromBlob(source) : await loadImage(source)
      try {
        return await this.encodeTexture(loaded, options)
      } finally {
        loaded.close?.()
      }
    }

    // Firefox's WebGPU does not yet accept VideoFrame in copyExternalImageToTexture.
    // Convert to ImageBitmap and recurse so cleanup stays localized.
    if (getFirefoxVersion() && isVideoFrame) {
      if ((source.format == "BGRA" || source.format == "BGRX") && this.#useFragmentShader) {
        // Choose BGRA format to avoid pixel format conversion in copyExternalImageToTexture.
        // The compute path needs a storage texture, and bgra8unorm is not storage bindable.
        options.input_bgra = true
      }
      const bitmap = await createImageBitmap(source)
      try {
        return await this.encodeTexture(bitmap, options)
      } finally {
        bitmap.close()
      }
    }

    const image = source
    this.#log("Loaded image", image)

    // VideoFrame uses displayWidth/displayHeight instead of width/height.
    const srcWidth = image.displayWidth ?? image.width
    const srcHeight = image.displayHeight ?? image.height

    if (isUncompressedRequest(options)) {
      return this.#encodeUncompressed(image, options, srcWidth, srcHeight)
    }

    const format = await this.#getBestMatchingFormat(options, image)

    // Load the pipeline and wait for it before touching any cached resource: everything from here to
    // queue.submit() must run without suspending, otherwise a concurrent encodeTexture()
    // call could overwrite or reallocate the cached textures and buffers underneath us.
    const pipeline = await this.#loadPipeline(format)
    const hdr = isFormatHDR(format)
    const hdrUtil = hdr ? await this.#loadHdrUtilPipelines() : null

    // Round up the size to meet WebGPU's 4-texel alignment requirement, unless the texture-compression-unaligned
    // feature lifts it. Only the top mip level of a compressed texture is subject to it.
    const alignment = this.#supportsUnalignedTextures || (options.outputMipLevel ?? 0) > 0 ? 1 : 4
    const width = Math.ceil(srcWidth / alignment) * alignment
    const height = Math.ceil(srcHeight / alignment) * alignment
    const blockSize = SparkBlockSize[format]

    // Determine mipmap counts: mipmapCount is the number of levels of the output texture,
    // encodedMipmapCount the number of levels this call writes (see resolveMipmapCount).
    const { mipmapCount, encodedMipmapCount } = resolveMipmapCount(options, width, height)
    const generateMipmaps = encodedMipmapCount > 1

    const { outputSize, bufferRanges } = computeMipmapLayout(width, height, blockSize, encodedMipmapCount)

    // @@ Add a warning when the user requests srgb, but the selected format does not support it.
    const srgb = (options.srgb || options.format?.endsWith("srgb")) && isFormatRGB(format)

    let colorMode = ColorMode.Linear
    if (srgb) {
      // In compat mode we perform sRGB conversion in the shader.
      colorMode = this.#compatibilityMode ? ColorMode.sRGBManual : ColorMode.sRGB
    }
    if (isFormatAlpha(format)) colorMode |= ColorMode.Alpha
    if (options.normal && !hdr) colorMode = ColorMode.Normal

    const webgpuFormat = SparkWebGPUFormats[format] + (srgb ? "-srgb" : "")

    // Resolve the output texture before creating any resource, so that a rejected
    // outputTexture has no side effects. A texture we cannot copy into never matches.
    const {
      reuse: reuseOutput,
      outputMipLevel,
      outputLayer,
      outputOriginX,
      outputOriginY
    } = resolveOutputTexture(
      options,
      options.outputTexture
        ? {
            width: options.outputTexture.width,
            height: options.outputTexture.height,
            mipLevelCount: options.outputTexture.mipLevelCount,
            layerCount: options.outputTexture.depthOrArrayLayers,
            // Only 2D textures (including arrays and cube maps, which are 2D with 6 layers) can
            // receive the result.
            format:
              options.outputTexture.usage & GPUTextureUsage.COPY_DST && options.outputTexture.dimension === "2d"
                ? options.outputTexture.format
                : "not copyable"
          }
        : null,
      { width, height, mipmapCount, encodedMipmapCount, format: webgpuFormat }
    )

    // For now let's just create a texture. Ideally we would use a staging buffer, but in WebGPU it's not possible to create a bufer that
    // both the host can write to and the device can read from a compute shader, so in practice we would need two buffers and to perform
    // an additional copy. This may still be faster than allocating a texture, but would consume more memory. Also, ideally we could use
    // a single temporary texture that is reused for all texture uploads, and resized/freed as needed.

    let inputUsage = this.#inputTextureUsage()

    // @@ We could potentially use a smaller format if the compressed format has fewer channels.
    // HDR input is always converted to rgba16float, which has enough range and precision for the HDR encoders.
    const inputFormat = hdr ? "rgba16float" : options.input_bgra ? "bgra8unorm" : "rgba8unorm"

    const inputViewFormats = this.#viewFormats(inputFormat)

    // Float textures cannot be copied to a texture of a different format, so convert them in the process pass.
    const needsFormatConversion = hdr && image instanceof GPUTexture && generateMipmaps && image.format != inputFormat
    const needsProcessing = options.flipY || width != srcWidth || height != srcHeight || needsFormatConversion

    if (!needsProcessing && !(image instanceof GPUTexture)) {
      inputUsage |= GPUTextureUsage.RENDER_ATTACHMENT // This is only necessary for the copyExternalImageToTexture codepath.
    }

    const counter = this.#encodeCounter++
    this.#time("create input texture #" + counter)

    const commandEncoder = this.#device.createCommandEncoder()

    commandEncoder.pushDebugGroup?.("spark process texture")

    if (this.#querySet && typeof commandEncoder.writeTimestamp === "function") {
      commandEncoder.writeTimestamp(this.#querySet, 0)
    }

    // Allocate input texture.
    let inputTexture

    if (needsProcessing || !(image instanceof GPUTexture && !generateMipmaps)) {
      inputTexture = this.#acquireInputTexture(width, height, encodedMipmapCount, inputFormat, inputUsage)
    }

    let tmpTexture

    if (needsProcessing) {
      if (image instanceof GPUTexture) {
        this.#processInputTexture(commandEncoder, image, inputTexture, width, height, srgb, options.flipY, hdrUtil)
      } else {
        // Create or reuse temporary texture using the input size. Exact size only: the resize
        // and flip shaders sample it with normalized coordinates over the whole texture.
        const needsTmpRealloc =
          !this.#cacheTempResources ||
          !this.#cachedTmpTexture ||
          this.#cachedTmpTexture.width !== srcWidth ||
          this.#cachedTmpTexture.height !== srcHeight ||
          this.#cachedTmpTexture.format != inputFormat

        if (this.#cacheTempResources && this.#cachedTmpTexture && !needsTmpRealloc) {
          tmpTexture = this.#cachedTmpTexture
        } else {
          if (this.#cacheTempResources && this.#cachedTmpTexture) {
            this.#cachedTmpTexture.destroy()
          }
          tmpTexture = this.#device.createTexture({
            size: [srcWidth, srcHeight, 1],
            mipLevelCount: 1,
            format: inputFormat,
            // RENDER_ATTACHMENT usage is necessary for copyExternalImageToTexture
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
            ...(inputViewFormats ? { viewFormats: inputViewFormats } : {})
          })
          if (this.#cacheTempResources) {
            this.#cachedTmpTexture = tmpTexture
          }
        }

        this.#device.queue.copyExternalImageToTexture({ source: image }, { texture: tmpTexture }, { width: srcWidth, height: srcHeight })

        this.#processInputTexture(commandEncoder, tmpTexture, inputTexture, width, height, colorMode, options.flipY, hdrUtil)
      }
    } else {
      if (image instanceof GPUTexture) {
        if (generateMipmaps) {
          // This copy is only necessary because input texture is expected to have mipmaps. It would be faster to
          // have a special case for mip 0 and use a separate texture for the remaining mips.

          // If input is a texture, copy the texture.
          commandEncoder.copyTextureToTexture({ texture: image }, { texture: inputTexture }, { width, height })
        } else {
          inputTexture = image
        }
      } else {
        // Otherwise copy external image.
        this.#device.queue.copyExternalImageToTexture({ source: image }, { texture: inputTexture }, { width, height })
      }
    }

    if (generateMipmaps) {
      this.#generateMipmaps(
        commandEncoder,
        inputTexture,
        encodedMipmapCount,
        width,
        height,
        colorMode,
        options.mipsAlphaScale,
        options.mipmapFilter,
        options.wrap,
        hdrUtil
      )
    }

    commandEncoder.popDebugGroup?.()

    this.#timeEnd("create input texture #" + counter)

    // Allocate output texture (see resolveOutputTexture above).
    const outputTexture = reuseOutput
      ? options.outputTexture
      : this.#device.createTexture({
          size: [width, height, 1],
          mipLevelCount: mipmapCount,
          format: webgpuFormat,
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        })

    // Create or reuse output buffer
    let outputBuffer
    if (this.#cacheTempResources && this.#cachedOutputBuffer && this.#cachedOutputBuffer.size >= outputSize) {
      outputBuffer = this.#cachedOutputBuffer
    } else {
      if (this.#cacheTempResources && this.#cachedOutputBuffer) {
        this.#cachedOutputBuffer.destroy()
      }
      // With a minimum cache size, allocate enough for that size (with a mip chain if hinted).
      let allocSize = outputSize
      if (this.#cacheMinSize > 0) {
        const allocMipmaps = generateMipmaps || this.#cacheAllocateMipmaps
        const minSize = this.#cacheMinSize
        const minLayout = computeMipmapLayout(minSize, minSize, blockSize, allocMipmaps ? fullMipmapCount(minSize, minSize) : 1)
        allocSize = Math.max(outputSize, minLayout.outputSize)
      }
      outputBuffer = this.#device.createBuffer({
        size: allocSize,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      })
      if (this.#cacheTempResources) {
        this.#cachedOutputBuffer = outputBuffer
      }
    }

    // Dispatch compute shader to encode the input texture in the output buffer.
    const label = `dispatch compute shader '${SparkFormatName[format]}' #${counter}`
    this.#time(label)

    commandEncoder.pushDebugGroup?.("spark encode texture")

    let args = {}
    if (this.#querySet && typeof commandEncoder.writeTimestamp !== "function") {
      args = {
        writeTimestamps: {
          querySet: this.#querySet,
          beginningOfPassWriteIndex: 0,
          endOfPassWriteIndex: 1
        }
      }
    }

    const pass = commandEncoder.beginComputePass(args)
    pass.setPipeline(pipeline)

    for (let m = 0; m < encodedMipmapCount; m++) {
      const bindGroup = this.#device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: inputTexture.createView({
              baseMipLevel: m,
              mipLevelCount: 1
            })
          },
          {
            binding: 1,
            resource: this.#defaultSampler
          },
          {
            binding: 2,
            resource: {
              buffer: outputBuffer,
              offset: bufferRanges[m].offset,
              size: bufferRanges[m].size
            }
          }
        ]
      })

      pass.setBindGroup(0, bindGroup)
      // Encoder shaders use @workgroup_size(16, 8, 1) to stay within compat mode's
      // maxComputeInvocationsPerWorkgroup limit of 128.
      pass.dispatchWorkgroups(Math.ceil(bufferRanges[m].bw / 16), Math.ceil(bufferRanges[m].bh / 8))
    }

    pass.end()

    for (let m = 0; m < encodedMipmapCount; m++) {
      // Copy from output buffer to output texture
      commandEncoder.copyBufferToTexture(
        {
          buffer: outputBuffer,
          offset: bufferRanges[m].offset,
          bytesPerRow: bufferRanges[m].bytesPerRow,
          rowsPerImage: bufferRanges[m].bh
        },
        {
          texture: outputTexture,
          mipLevel: outputMipLevel + m,
          origin: { x: outputOriginX, y: outputOriginY, z: outputLayer }
        },
        {
          width: bufferRanges[m].bw * 4,
          height: bufferRanges[m].bh * 4,
          depthOrArrayLayers: 1
        }
      )
    }

    if (this.#querySet && typeof commandEncoder.writeTimestamp === "function") {
      commandEncoder.writeTimestamp(this.#querySet, 1)
    }

    commandEncoder.popDebugGroup?.()

    this.#device.queue.submit([commandEncoder.finish()])

    this.#timeEnd(label)

    // Cleanup temporary resources (unless cached)
    if (!this.#cacheTempResources) {
      tmpTexture?.destroy()
      if (inputTexture != image) {
        inputTexture?.destroy()
      }
      outputBuffer?.destroy()
    }

    return outputTexture
  }

  // Both view formats are always requested, since a cached texture may be reused by an encode in the other color space.
  // Compatibility mode forbits multi-format views, so we do not alias and rely on sRGBManual in the shader.
  #viewFormats(format) {
    return this.#compatibilityMode || format.endsWith("float") ? undefined : [format, `${format}-srgb`]
  }

  // Usage of the texture that holds the source image and its mipmaps.
  #inputTextureUsage() {
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    return usage | (this.#useFragmentShader ? GPUTextureUsage.RENDER_ATTACHMENT : GPUTextureUsage.STORAGE_BINDING)
  }

  // Create or reuse the input texture. A cached texture is only reused when it has exactly the
  // same size as the image: the mipmap and encoder shaders size themselves from the texture
  // (edge blocks and mip filters fetch past the image extent), so a larger texture would
  // bleed the previous image into the result. See https://github.com/Ludicon/spark.js/issues/42.
  // It also needs every usage of this encode. Extra usages are fine.
  #acquireInputTexture(width, height, mipmapCount, format, usage) {
    const cached = this.#cachedInputTexture
    if (
      this.#cacheTempResources &&
      cached &&
      cached.width === width &&
      cached.height === height &&
      cached.format === format &&
      (cached.usage & usage) === usage &&
      cached.mipLevelCount >= mipmapCount
    ) {
      return cached
    }

    if (this.#cacheTempResources) cached?.destroy()

    // When caching, honor the mipmap allocation hint (minSize does not apply, see above).
    const allocMipLevelCount = Math.max(mipmapCount, this.#cacheAllocateMipmaps ? fullMipmapCount(width, height) : 1)
    const viewFormats = this.#viewFormats(format)
    const texture = this.#device.createTexture({
      size: [width, height, 1],
      mipLevelCount: allocMipLevelCount,
      format,
      usage,
      ...(viewFormats ? { viewFormats } : {})
    })
    if (this.#cacheTempResources) {
      this.#cachedInputTexture = texture
    }
    return texture
  }

  async #resolveUncompressedChannelCount(options, image) {
    const formatOption = options.format ?? "rgb"
    if (formatOption != "auto") {
      const channels = resolveChannelCount(formatOption, SparkFormatMap)
      if (channels === undefined) {
        throw new Error(`Unsupported format: ${formatOption}`)
      }
      return channels
    }

    if (options.hdr || options.srgb) return 3
    if (options.normal) return 2
    if (image instanceof GPUTexture) {
      if (image.format == "r8unorm" || image.format == "r16unorm") return 1
      if (image.format == "rg8unorm" || image.format == "rg16unorm") return 2
      return this.#detectChannelCountGPU(image)
    }
    return this.#detectChannelCount(imageToByteArray(image))
  }

  // encodeTexture without the codecs. Whenever possible the image is uploaded, and its mipmaps
  // generated, directly in the output texture. An rgba8unorm intermediate texture is only needed
  // for sRGB mipmaps (sRGB textures cannot be written by compute shaders), for r8 and rg8 mipmaps
  // (not storage formats), and to write into a caller's texture. HDR textures are rgba16float, and
  // rgb9e5 is packed from an rgba16float intermediate by a compute shader.
  async #encodeUncompressed(image, options, width, height) {
    const channels = await this.#resolveUncompressedChannelCount(options, image)
    const { format, hdr, packed, srgb } = uncompressedFormat(options, channels)
    const hdrUtil = hdr ? await this.#loadHdrUtilPipelines() : null
    const packPipeline = packed ? await this.#loadPackPipeline() : null

    // No awaits past this point: the cached input texture is shared with concurrent encodes.
    const { mipmapCount, encodedMipmapCount } = resolveMipmapCount(options, width, height, 1)
    const generateMipmaps = encodedMipmapCount > 1

    // r8 and rg8 are written by rendering, rgba8 can also be written with a copy.
    let requiredUsage = GPUTextureUsage.COPY_DST
    if (channels < 3) requiredUsage |= GPUTextureUsage.RENDER_ATTACHMENT

    const existing = options.outputTexture
    const { reuse, outputMipLevel, outputLayer, outputOriginX, outputOriginY } = resolveOutputTexture(
      options,
      existing
        ? {
            width: existing.width,
            height: existing.height,
            mipLevelCount: existing.mipLevelCount,
            layerCount: existing.depthOrArrayLayers,
            format: (existing.usage & requiredUsage) === requiredUsage && existing.dimension === "2d" ? existing.format : "not copyable"
          }
        : null,
      { width, height, mipmapCount, encodedMipmapCount, format }
    )

    const workingFormat = hdr ? "rgba16float" : "rgba8unorm"
    const workInOutput = !reuse && format === workingFormat

    let outputTexture = existing
    if (!reuse) {
      let usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC
      if (!packed) usage |= GPUTextureUsage.RENDER_ATTACHMENT // rgb9e5 is not renderable.
      if (workInOutput && generateMipmaps && !this.#useFragmentShader) usage |= GPUTextureUsage.STORAGE_BINDING
      outputTexture = this.#device.createTexture({ size: [width, height, 1], mipLevelCount: mipmapCount, format, usage })
    }

    const isTexture = image instanceof GPUTexture
    const flipY = Boolean(options.flipY)
    const destination = level => ({
      texture: outputTexture,
      mipLevel: outputMipLevel + level,
      origin: { x: outputOriginX, y: outputOriginY, z: outputLayer }
    })

    if (!isTexture && !generateMipmaps && !packed && outputTexture.usage & GPUTextureUsage.RENDER_ATTACHMENT) {
      this.#device.queue.copyExternalImageToTexture({ source: image, flipY }, destination(0), { width, height })
      return outputTexture
    }

    const workingTexture = workInOutput
      ? outputTexture
      : this.#acquireInputTexture(
          width,
          height,
          encodedMipmapCount,
          workingFormat,
          this.#inputTextureUsage() | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT
        )

    const commandEncoder = this.#device.createCommandEncoder()
    commandEncoder.pushDebugGroup?.("spark load texture")

    let sourceCopy // Holds the bytes of an sRGB source, so that sampling does not decode them.

    if (!isTexture) {
      this.#device.queue.copyExternalImageToTexture({ source: image, flipY }, { texture: workingTexture }, { width, height })
    } else if (!flipY && image.usage & GPUTextureUsage.COPY_SRC && baseFormat(image.format) === workingTexture.format) {
      commandEncoder.copyTextureToTexture({ texture: image }, { texture: workingTexture }, { width, height })
    } else {
      let source = image
      // HDR textures are linear, so sRGB sources are decoded by sampling them.
      if (!hdr && image.format.endsWith("-srgb")) {
        sourceCopy = this.#device.createTexture({
          size: [width, height, 1],
          format: baseFormat(image.format),
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        })
        commandEncoder.copyTextureToTexture({ texture: image }, { texture: sourceCopy }, { width, height })
        source = sourceCopy
      }
      this.#blit(commandEncoder, source, 0, { texture: workingTexture }, { width, height, flipY })
    }

    if (generateMipmaps) {
      let colorMode = ColorMode.Linear
      if (srgb) colorMode = this.#compatibilityMode ? ColorMode.sRGBManual : ColorMode.sRGB
      if (channels == 4) colorMode |= ColorMode.Alpha
      if (options.normal && !hdr) colorMode = ColorMode.Normal

      this.#generateMipmaps(
        commandEncoder,
        workingTexture,
        encodedMipmapCount,
        width,
        height,
        colorMode,
        options.mipsAlphaScale,
        options.mipmapFilter,
        options.wrap,
        hdrUtil
      )
    }

    let packBuffer
    if (packed) {
      packBuffer = this.#packLevels(commandEncoder, packPipeline, workingTexture, encodedMipmapCount, width, height, destination)
    } else if (workingTexture !== outputTexture) {
      let w = width
      let h = height
      for (let level = 0; level < encodedMipmapCount; level++) {
        if (channels >= 3) {
          commandEncoder.copyTextureToTexture({ texture: workingTexture, mipLevel: level }, destination(level), { width: w, height: h })
        } else {
          this.#blit(commandEncoder, workingTexture, level, destination(level), { width: w, height: h })
        }
        w = Math.max(1, Math.floor(w / 2))
        h = Math.max(1, Math.floor(h / 2))
      }
    }

    commandEncoder.popDebugGroup?.()
    this.#device.queue.submit([commandEncoder.finish()])

    sourceCopy?.destroy()
    if (!this.#cacheTempResources) {
      packBuffer?.destroy()
      if (workingTexture !== outputTexture) workingTexture.destroy()
    }

    return outputTexture
  }

  #loadPackPipeline() {
    this.#packPipeline ??= (async () => {
      const module = this.#device.createShaderModule({ code: await shaders["rgb9e5.wgsl"](), label: "rgb9e5" })
      return this.#device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "pack" } })
    })()
    return this.#packPipeline
  }

  // Pack the mip levels of an rgba16float texture into rgb9e5, through a buffer. Returns the buffer.
  #packLevels(encoder, pipeline, source, mipmapCount, width, height, destination) {
    const levels = []
    let size = 0
    for (let level = 0; level < mipmapCount; level++) {
      const w = Math.max(1, width >> level)
      const h = Math.max(1, height >> level)
      const bytesPerRow = Math.ceil((w * 4) / BYTES_PER_ROW_ALIGNMENT) * BYTES_PER_ROW_ALIGNMENT
      levels.push({ w, h, bytesPerRow, offset: size })
      size += bytesPerRow * h
    }

    let buffer = this.#cachedOutputBuffer
    if (!this.#cacheTempResources || !buffer || buffer.size < size) {
      if (this.#cacheTempResources) buffer?.destroy()
      buffer = this.#device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
      if (this.#cacheTempResources) this.#cachedOutputBuffer = buffer
    }

    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    for (const [level, { w, h, bytesPerRow, offset }] of levels.entries()) {
      const bindGroup = this.#device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: source.createView({ baseMipLevel: level, mipLevelCount: 1, usage: GPUTextureUsage.TEXTURE_BINDING }) },
          { binding: 1, resource: { buffer, offset, size: bytesPerRow * h } }
        ]
      })
      pass.setBindGroup(0, bindGroup)
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8))
    }
    pass.end()

    for (const [level, { w, h, bytesPerRow, offset }] of levels.entries()) {
      encoder.copyBufferToTexture({ buffer, offset, bytesPerRow }, destination(level), { width: w, height: h })
    }
    return buffer
  }

  // Render a mip level of `source` into a region of a mip level and layer of another texture,
  // converting the format, and flipping it vertically if requested.
  #blit(encoder, source, sourceLevel, { texture, mipLevel = 0, origin = {} }, { width, height, flipY = false }) {
    const key = texture.format + (flipY ? " flipped" : "")
    let pipeline = this.#blitPipelines.get(key)
    if (!pipeline) {
      pipeline = this.#device.createRenderPipeline({
        label: `blit-pipeline-${key}`,
        layout: "auto",
        vertex: { module: this.#utilsModule, entryPoint: "fullscreen_vs" },
        fragment: { module: this.#utilsModule, entryPoint: flipY ? "flipy_fs" : "resize_fs", targets: [{ format: texture.format }] },
        primitive: { topology: "triangle-strip", stripIndexFormat: "uint32" }
      })
      this.#blitPipelines.set(key, pipeline)
    }

    this.#updateUniformBuffer(BLIT_UNIFORM_SLOT, ColorMode.Linear)

    const bindGroup = this.#device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: source.createView({ baseMipLevel: sourceLevel, mipLevelCount: 1, usage: GPUTextureUsage.TEXTURE_BINDING }) },
        { binding: 2, resource: this.#defaultSampler },
        this.#uniformBinding(BLIT_UNIFORM_SLOT)
      ]
    })

    const view = texture.createView({
      baseMipLevel: mipLevel,
      mipLevelCount: 1,
      baseArrayLayer: origin.z ?? 0,
      arrayLayerCount: 1,
      dimension: "2d",
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    })

    // Load, so that the texels outside of the viewport are preserved.
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: "load", storeOp: "store" }] })
    pass.setViewport(origin.x ?? 0, origin.y ?? 0, width, height, 0, 1)
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroup)
    pass.draw(4)
    pass.end()
  }

  /**
   * Returns the time (in milliseconds) it took to perform the most recent `encodeTexture()` call.
   *
   * This function resolves GPU timestamp queries that were recorded before and after the
   * compression dispatch in `encodeTexture()`. It waits for the GPU to finish processing,
   * reads back the timestamps, and computes the elapsed GPU time.
   *
   * Must be called *after* `encodeTexture()` has been invoked and submitted.
   *
   * @async
   * @returns {Promise<number>} Elapsed GPU time in milliseconds.
   *
   * @example
   * await spark.encodeTexture(...);
   * const elapsed = await spark.getTimeElapsed();
   * console.log(`Encode took ${elapsed.toFixed(2)} ms`);
   *
   * @throws {Error} If the GPU work has not been submitted, or if timestamp queries fail.
   */
  async getTimeElapsed() {
    if (!this.#querySet) {
      return 0
      //throw new Error("Timestamp queries not supported.");
    }

    const commandEncoder = this.#device.createCommandEncoder()

    commandEncoder.resolveQuerySet(this.#querySet, 0, 2, this.#queryBuffer, 0)

    // This copyBufferToBuffer crashes on current Safari.
    // Must use the 5 argument variant, the 3 argument variant crashes in Opera.
    commandEncoder.copyBufferToBuffer(this.#queryBuffer, 0, this.#queryReadbackBuffer, 0, 16)

    this.#device.queue.submit([commandEncoder.finish()])

    await this.#device.queue.onSubmittedWorkDone()

    await this.#queryReadbackBuffer.mapAsync(GPUMapMode.READ)
    const arrayBuffer = this.#queryReadbackBuffer.getMappedRange()
    const timestamps = new BigUint64Array(arrayBuffer)

    const t0 = timestamps[0]
    const t1 = timestamps[1]

    this.#queryReadbackBuffer.unmap()

    const elapsedNanoseconds = Number(t1 - t0)
    const elapsedMilliseconds = elapsedNanoseconds / 1e6

    return elapsedMilliseconds
  }

  async #init(device, preload, useTimestampQueries, verbose, cacheTempResources, codecs) {
    assert(device, "device is required")
    assert(isWebGPU(device), "device is not a WebGPU device")

    this.#device = device
    this.#verbose = verbose
    const cache = parseCacheTempResources(cacheTempResources)
    this.#cacheTempResources = cache.enabled
    this.#cacheMinSize = Math.min(cache.minSize, device.limits.maxTextureDimension2D)
    this.#cacheAllocateMipmaps = cache.allocateMipmaps
    // Core devices expose the "core-features-and-limits" feature; compat devices don't.
    this.#compatibilityMode = !device.features.has("core-features-and-limits")
    // When supported, texture-compression-unaligned lifts the block alignment requirement.
    this.#supportsUnalignedTextures = device.features.has("texture-compression-unaligned")

    this.#codecs = codecs
    this.#supportedFormats = codecs ? detectWebGPUFormats(this.#device) : new Set()
    this.#defaultSampler = this.#device.createSampler({
      magFilter: "linear",
      minFilter: "linear"
    })
    this.#wrapSamplers = {
      clamp: this.#defaultSampler,
      repeat: this.#device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" }),
      mirror: this.#device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "mirror-repeat", addressModeV: "mirror-repeat" })
    }

    // Create uniform buffer for the mipmap shader.
    // 256 unless the caller requested a smaller minUniformBufferOffsetAlignment for the device.
    this.#uniformSlotStride = this.#device.limits.minUniformBufferOffsetAlignment
    this.#uniformBuffer = this.#device.createBuffer({
      size: this.#uniformSlotStride * UNIFORM_SLOT_COUNT,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    })

    if (useTimestampQueries && this.#device.features.has("timestamp-query")) {
      const webkitVersion = getSafariVersion()
      const firefoxVersion = getFirefoxVersion()

      // Safari: Copies from the query buffer to the readback buffer crash on Safari prior version 26.
      // Firefox: these createBuffers cause a device lost during shader module compilation. Maybe only on MacOS?
      if ((!webkitVersion || webkitVersion >= 26) && !firefoxVersion) {
        this.#querySet = this.#device.createQuerySet({
          type: "timestamp",
          count: 2
        })

        this.#queryBuffer = this.#device.createBuffer({
          size: 16, // 2 timestamps × 8 bytes each
          usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.QUERY_RESOLVE
        })

        this.#queryReadbackBuffer = this.#device.createBuffer({
          size: 16, // 2 timestamps × 8 bytes each
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        })
      }
    }

    this.#supportsFloat16 = this.#device.features.has("shader-f16")

    // @@ Do this in parallel.
    await this.#loadUtilPipelines()

    // Kick off parallel compilation of supported formats. Should we only compile a subset requested by the user?
    if (preload) {
      let formatsToLoad
      if (Array.isArray(preload)) {
        formatsToLoad = preload.map(n => this.#getPreferredFormat(n, false))
      } else {
        formatsToLoad = this.#supportedFormats
      }

      for (const format of formatsToLoad) {
        if (format !== undefined && !this.#pipelines[format]) {
          // Don't await — let them compile in the background
          this.#loadPipeline(format).catch(err => {
            console.error(`Failed to preload pipeline for format ${format}:`, err)
          })
        }
      }
    }
  }

  async #loadUtilPipelines() {
    // Load shader and pipeline
    const shaderModule = this.#device.createShaderModule({
      code: await shaders["utils.wgsl"](),
      label: "utils"
    })
    this.#utilsModule = shaderModule

    // Optional: check for compilation errors
    if (typeof shaderModule.compilationInfo == "function") {
      const info = await shaderModule.compilationInfo()
      if (info.messages.some(msg => msg.type == "error")) {
        console.error("WGSL compilation errors:")
        for (const msg of info.messages) {
          console.error(msg)
        }
        throw new Error("Shader compilation failed")
      }
    }

    // Firefox version 148 did not correctly support textures with srgb and non-srgb view formats,
    // which made it impossible to use an srgb texture for storage. To work around it, mipmaps were generated
    // with fragment shaders and render passes. As of version 162 this appears to be fixed so we don't need
    // to enable that workaround anymore. For more details see:
    // https://github.com/Ludicon/spark.js/issues/1
    // https://bugzilla.mozilla.org/show_bug.cgi?id=1977241
    // The fragment shader code path is still useful when running in compatibilityMode, so it cannot be removed.
    // Another caveat is that initializing textures with BGRA8 pixel format is more efficient in Firefox
    // because it matches the internal format representation. This format does not support storage in WebGPU,
    // but it was used in the fragment shader code path, so in some cases it may be faster than the compute version.
    const firefoxVersion = getFirefoxVersion()
    if ((firefoxVersion && firefoxVersion < 162) || this.#compatibilityMode) {
      // Compatibility mode disallows binding the same texture through views with
      // different formats (the rgba8unorm <-> rgba8unorm-srgb trick), so we have to
      // use the fragment-shader path that does not rely on storage textures.
      this.#useFragmentShader = true
    }

    if (this.#useFragmentShader) {
      this.#mipmapPipeline = {}
      this.#resizePipeline = {}
      this.#flipYPipeline = {}

      const formats = ["rgba8unorm-srgb", "rgba8unorm", "bgra8unorm-srgb", "bgra8unorm"]

      for (const format of formats) {
        this.#mipmapPipeline[format] = this.#device.createRenderPipeline({
          label: `mipmap-pipeline-${format}`,
          layout: "auto",
          vertex: {
            module: shaderModule,
            entryPoint: "fullscreen_vs"
          },
          fragment: {
            module: shaderModule,
            entryPoint: "mipmap_fs",
            targets: [{ format }]
          },
          primitive: {
            topology: "triangle-strip",
            stripIndexFormat: "uint32"
          }
        })

        this.#resizePipeline[format] = this.#device.createRenderPipeline({
          label: `resize-pipeline-${format}`,
          layout: "auto",
          vertex: {
            module: shaderModule,
            entryPoint: "fullscreen_vs"
          },
          fragment: {
            module: shaderModule,
            entryPoint: "resize_fs",
            targets: [{ format }]
          },
          primitive: {
            topology: "triangle-strip",
            stripIndexFormat: "uint32"
          }
        })

        this.#flipYPipeline[format] = this.#device.createRenderPipeline({
          label: `flip-y-pipeline-${format}`,
          layout: "auto",
          vertex: {
            module: shaderModule,
            entryPoint: "fullscreen_vs"
          },
          fragment: {
            module: shaderModule,
            entryPoint: "flipy_fs",
            targets: [{ format }]
          },
          primitive: {
            topology: "triangle-strip",
            stripIndexFormat: "uint32"
          }
        })
      }
    } else {
      this.#mipmapPipeline = this.#device.createComputePipeline({
        layout: "auto",
        compute: {
          module: shaderModule,
          entryPoint: "mipmap"
        }
      })

      this.#sharpMipmapPipeline = this.#device.createComputePipeline({
        layout: "auto",
        compute: {
          module: shaderModule,
          entryPoint: "sharp_mipmap"
        }
      })

      this.#resizePipeline = this.#device.createComputePipeline({
        layout: "auto",
        compute: {
          module: shaderModule,
          entryPoint: "resize"
        }
      })

      this.#flipYPipeline = this.#device.createComputePipeline({
        layout: "auto",
        compute: {
          module: shaderModule,
          entryPoint: "flipy"
        }
      })
    }

    this.#detectChannelCountPipeline = await this.#device.createComputePipelineAsync({
      layout: "auto",
      compute: {
        module: shaderModule,
        entryPoint: "detect_channel_count"
      }
    })
  }

  // Utility pipelines that write rgba16float instead of rgba8unorm. There is no sharp filter, since its negative
  // lobes can produce out of range values with HDR data.
  #loadHdrUtilPipelines() {
    if (this.#hdrUtilPipelines) return this.#hdrUtilPipelines

    this.#hdrUtilPipelines = (async () => {
      let code = await shaders["utils.wgsl"]()
      code = code.replace("texture_storage_2d<rgba8unorm, write>", "texture_storage_2d<rgba16float, write>")
      const module = this.#device.createShaderModule({ code, label: "utils-hdr" })

      if (this.#useFragmentShader) {
        const make = (label, entryPoint) =>
          this.#device.createRenderPipeline({
            label,
            layout: "auto",
            vertex: { module, entryPoint: "fullscreen_vs" },
            fragment: { module, entryPoint, targets: [{ format: "rgba16float" }] },
            primitive: { topology: "triangle-strip", stripIndexFormat: "uint32" }
          })
        return {
          mipmap: { rgba16float: make("mipmap-pipeline-rgba16float", "mipmap_fs") },
          resize: { rgba16float: make("resize-pipeline-rgba16float", "resize_fs") },
          flipY: { rgba16float: make("flip-y-pipeline-rgba16float", "flipy_fs") }
        }
      }

      const make = entryPoint => this.#device.createComputePipeline({ layout: "auto", compute: { module, entryPoint } })
      return { mipmap: make("mipmap"), resize: make("resize"), flipY: make("flipy") }
    })()

    return this.#hdrUtilPipelines
  }

  #loadPipeline(format) {
    if (this.#pipelines[format]) {
      return this.#pipelines[format]
    }

    const pipelinePromise = (async () => {
      this.#time("loadPipeline " + SparkFormatName[format])

      const shaderFile = SparkShaderFiles[format]
      assert(shaderFile, `No shader available for format ${SparkFormatName[format]}`)

      let shaderCode = await shaders[shaderFile]()

      if (!this.#supportsFloat16) {
        // @@ Implement a faster parser?
        // prettier-ignore
        shaderCode = shaderCode
          .replace(/^enable f16;\s*/m, "")            // remove prefix
          .replace(/\bf16\b/g, "f32")                 // replace f16 by f32
          .replace(/\bvec([234])h\b/g, "vec$1f")      // replace half vectors
          .replace(/\bmat([234]x[234])h/g, "mat$1f")  // replace half matrices
          .replace(/\b(\d*\.\d+|\d+\.)h\b/g, "$1") // replace half literals
      }

      const shaderModule = this.#device.createShaderModule({
        code: shaderCode,
        label: SparkFormatName[format]
      })

      // Optional: check for compilation errors
      if (typeof shaderModule.getCompilationInfo == "function") {
        const info = await shaderModule.getCompilationInfo()
        if (info.messages.some(msg => msg.type == "error")) {
          console.error("WGSL compilation errors:")
          for (const msg of info.messages) {
            console.error(msg)
          }
          throw new Error("Shader compilation failed")
        }
      }

      const pipeline = await this.#device.createComputePipelineAsync({
        layout: "auto",
        compute: {
          module: shaderModule,
          entryPoint: "main"
        }
      })

      this.#timeEnd("loadPipeline " + SparkFormatName[format])

      return pipeline
    })()

    this.#pipelines[format] = pipelinePromise
    return pipelinePromise
  }

  #isFormatSupported(format) {
    return this.#supportedFormats.has(format)
  }

  #getPreferredFormat(format, preferLowQuality, hdr = false) {
    // The "hdr" format name implies hdr.
    if (format == "hdr") hdr = true

    // First check if the format is an explicit format.
    const explicitFormat = SparkFormatMap[format]
    if (explicitFormat != undefined && this.#isFormatSupported(explicitFormat)) {
      return explicitFormat
    }

    // HDR formats only support RGB. Generic names like "rgb" or "astc" resolve to them when hdr is set.
    if (hdr) {
      const hdrOrder = ["bc6h-rgb", "astc-4x4-hdr-rgb"]
      for (const key of hdrOrder) {
        if ((format == "rgb" || format == "hdr" || key.includes(format)) && this.#isFormatSupported(SparkFormatMap[key])) {
          return SparkFormatMap[key]
        }
      }
      return undefined
    }

    // Otherwise, try to match it based on the preferenceOrder. Formats are sorted by number of channel and quality.
    const preferenceOrder = preferLowQuality
      ? ["bc4-r", "eac-r", "bc5-rg", "eac-rg", "bc1-rgb", "etc2-rgb", "bc7-rgb", "astc-rgb", "astc-4x4-rgb", "bc7-rgba", "astc-rgba", "astc-4x4-rgba"]
      : ["bc4-r", "eac-r", "bc5-rg", "eac-rg", "bc7-rgb", "astc-rgb", "astc-4x4-rgb", "bc1-rgb", "etc2-rgb", "bc7-rgba", "astc-rgba", "astc-4x4-rgba"]

    // This allows selecting the best format using a substring like "rgb" or "astc"
    for (const key of preferenceOrder) {
      if (key.includes(format) && this.#isFormatSupported(SparkFormatMap[key])) {
        return SparkFormatMap[key]
      }
    }
  }

  async #getBestMatchingFormat(options, image) {
    if (options.format == undefined) {
      options.format = "rgb"
    } else if (options.format == "auto" && options.hdr) {
      // HDR content has no alpha or normal variants, just pick the best supported RGB format.
      options.format = "rgb"
    } else if (options.format == "auto") {
      if (options.srgb) {
        if (this.#isFormatSupported(SparkFormat.BC7_RGB)) return SparkFormat.BC7_RGB
        if (this.#isFormatSupported(SparkFormat.ASTC_4x4_RGB)) return SparkFormat.ASTC_4x4_RGB
        if (this.#isFormatSupported(SparkFormat.BC1_RGB)) return SparkFormat.BC1_RGB
        if (this.#isFormatSupported(SparkFormat.ETC2_RGB)) return SparkFormat.ETC2_RGB
      } else if (options.normal) {
        if (this.#isFormatSupported(SparkFormat.BC5_RG)) return SparkFormat.BC5_RG
        if (this.#isFormatSupported(SparkFormat.EAC_RG)) return SparkFormat.EAC_RG
      } else {
        let channelCount
        if (image instanceof GPUTexture) {
          // Take shortcuts for formats with reduced channel counts.
          if (image.format == "r8unorm" || image.format == "r16unorm") channelCount = 1
          else if (image.format == "rg8unorm" || image.format == "rg16unorm") channelCount = 2
          else {
            channelCount = await this.#detectChannelCountGPU(image)
          }
        } else {
          const buffer = imageToByteArray(image)
          channelCount = this.#detectChannelCount(buffer)
        }

        if (channelCount == 4) {
          if (this.#isFormatSupported(SparkFormat.BC7_RGBA)) return SparkFormat.BC7_RGBA
          if (this.#isFormatSupported(SparkFormat.ASTC_4x4_RGBA)) return SparkFormat.ASTC_4x4_RGBA
        } else if (channelCount == 3) {
          if (this.#isFormatSupported(SparkFormat.BC7_RGB)) return SparkFormat.BC7_RGB
          if (this.#isFormatSupported(SparkFormat.ASTC_4x4_RGB)) return SparkFormat.ASTC_4x4_RGB
          if (this.#isFormatSupported(SparkFormat.BC1_RGB)) return SparkFormat.BC1_RGB
          if (this.#isFormatSupported(SparkFormat.ETC2_RGB)) return SparkFormat.ETC2_RGB
        } else if (channelCount == 2) {
          if (this.#isFormatSupported(SparkFormat.BC5_RG)) return SparkFormat.BC5_RG
          if (this.#isFormatSupported(SparkFormat.EAC_RG)) return SparkFormat.EAC_RG
        } else if (channelCount == 1) {
          if (this.#isFormatSupported(SparkFormat.BC4_R)) return SparkFormat.BC4_R
          if (this.#isFormatSupported(SparkFormat.EAC_R)) return SparkFormat.EAC_R
        }
      }

      throw new Error("No supported format found.")
    }

    const format = this.#getPreferredFormat(options.format, options.preferLowQuality, !!options.hdr)
    if (format === undefined) {
      throw new Error(options.hdr || options.format == "hdr" ? `Unsupported HDR format: ${options.format}` : `Unsupported format: ${options.format}`)
    }

    return format
  }

  #detectChannelCount(imageData) {
    let opaque = true
    let grayscale = true
    let invalidNormalCount = 0

    const count = Math.min(1024 * 128, imageData.length)
    for (let i = 0; i < count; i += 4) {
      const r = imageData[i] / 255
      const g = imageData[i + 1] / 255
      const b = imageData[i + 2] / 255
      const a = imageData[i + 3]

      if (a < 255) opaque = false
      if (r != g || g != b) grayscale = false

      const x = 2 * r - 1
      const y = 2 * g - 1
      const z = 2 * b - 1
      const len2 = x * x + y * y + z * z
      const len = Math.sqrt(len2)

      if (Math.abs(len - 1) > 0.2 || z < -0.1) invalidNormalCount += 1
    }

    if (!opaque) return 4
    if (grayscale) return 1
    if (4 * 4 * invalidNormalCount < count) return 2
    return 3
  }

  async #detectChannelCountGPU(texture) {
    const counterSize = 12 // 3 * 4 bytes (u32)

    // Create atomic counter buffer.
    const counterBuffer = this.#device.createBuffer({
      size: counterSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    })

    // Create a readback buffer.
    const readbackBuffer = this.#device.createBuffer({
      size: counterSize,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    })

    // Create bind group
    const bindGroup = this.#device.createBindGroup({
      layout: this.#detectChannelCountPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: texture.createView() },
        { binding: 1, resource: { buffer: counterBuffer } }
      ]
    })

    const encoder = this.#device.createCommandEncoder()

    // Dispatch compute shader
    const pass = encoder.beginComputePass()
    pass.setPipeline(this.#detectChannelCountPipeline)
    pass.setBindGroup(0, bindGroup)

    const { width, height } = texture
    const dispatchX = Math.ceil(width / 8)
    const dispatchY = Math.ceil(height / 8)
    pass.dispatchWorkgroups(dispatchX, dispatchY)
    pass.end()

    // Copy counter buffer to readback buffer
    encoder.copyBufferToBuffer(counterBuffer, 0, readbackBuffer, 0, counterSize)

    // Submit commands
    this.#device.queue.submit([encoder.finish()])

    // Wait for GPU to complete and read back results
    await this.#device.queue.onSubmittedWorkDone()

    await readbackBuffer.mapAsync(GPUMapMode.READ)
    const view = new Uint32Array(readbackBuffer.getMappedRange())
    const opaque = view[0] == 0
    const grayscale = view[1] == 0
    const invalidNormalCount = view[2]
    readbackBuffer.unmap()

    readbackBuffer.destroy()
    counterBuffer.destroy()

    if (!opaque) return 4
    if (grayscale) return 1
    if (4 * invalidNormalCount < width * height) return 2
    return 3
  }

  // Write Params for one slot of the uniform buffer. Slot 0 is used by passes that don't scale
  // alpha; mip level i (i >= 1) uses slot i so each level's pass reads its own alpha scale.
  #updateUniformBuffer(slot, colorMode, alphaScale = 1.0) {
    assert(slot < UNIFORM_SLOT_COUNT, "too many mip levels")

    const uniformData = new ArrayBuffer(UNIFORM_SLOT_SIZE)
    const uniformDataView = new DataView(uniformData)
    uniformDataView.setUint32(0, colorMode, true)
    uniformDataView.setFloat32(4, alphaScale, true)

    this.#device.queue.writeBuffer(this.#uniformBuffer, slot * this.#uniformSlotStride, uniformData)
  }

  // Bind group entry for one slot of the uniform buffer.
  #uniformBinding(slot) {
    return {
      binding: 3,
      resource: { buffer: this.#uniformBuffer, offset: slot * this.#uniformSlotStride, size: UNIFORM_SLOT_SIZE }
    }
  }

  // Apply scaling and flipY transform.
  #processInputTexture(encoder, inputTexture, outputTexture, width, height, colorMode, flipY, hdrUtil) {
    if (this.#useFragmentShader) {
      this.#processInputTextureFragmentShader(encoder, inputTexture, outputTexture, width, height, colorMode, flipY, hdrUtil)
      return
    }

    this.#updateUniformBuffer(0, colorMode)

    const pass = encoder.beginComputePass()

    const pipeline = hdrUtil ? (flipY ? hdrUtil.flipY : hdrUtil.resize) : flipY ? this.#flipYPipeline : this.#resizePipeline

    pass.setPipeline(pipeline)

    const bindGroup = this.#device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        {
          binding: 0,
          resource: inputTexture.createView({
            baseMipLevel: 0,
            mipLevelCount: 1,
            format: hdrUtil ? inputTexture.format : (colorMode & ColorMode.sRGB) != 0 ? "rgba8unorm-srgb" : "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING
          })
        },
        {
          binding: 1,
          resource: outputTexture.createView({
            baseMipLevel: 0,
            mipLevelCount: 1,
            dimension: "2d",
            format: hdrUtil ? "rgba16float" : "rgba8unorm",
            usage: GPUTextureUsage.STORAGE_BINDING
          })
        },
        {
          binding: 2,
          resource: this.#defaultSampler
        },
        this.#uniformBinding(0)
      ]
    })

    pass.setBindGroup(0, bindGroup)
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))

    pass.end()
  }

  // Apply scaling and flipY transform.
  #processInputTextureFragmentShader(encoder, inputTexture, outputTexture, width, height, colorMode, flipY, hdrUtil) {
    const format = inputTexture.format + ((colorMode & ColorMode.sRGB) != 0 ? "-srgb" : "")
    // HDR sources can have any float format, but the destination is always rgba16float.
    const dstFormat = hdrUtil ? "rgba16float" : format

    const dstView = outputTexture.createView({
      baseMipLevel: 0,
      mipLevelCount: 1,
      dimension: "2d",
      format: dstFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    })

    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: dstView,
          loadOp: "clear",
          storeOp: "store",
          clearValue: [0, 0, 0, 0]
        }
      ]
    })

    this.#updateUniformBuffer(0, colorMode)

    const pipelines = hdrUtil ? { flipY: hdrUtil.flipY, resize: hdrUtil.resize } : { flipY: this.#flipYPipeline, resize: this.#resizePipeline }
    const pipeline = (flipY ? pipelines.flipY : pipelines.resize)[dstFormat]
    pass.setPipeline(pipeline)

    const bindGroup = this.#device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        {
          binding: 0,
          resource: inputTexture.createView({
            baseMipLevel: 0,
            mipLevelCount: 1,
            format: format,
            usage: GPUTextureUsage.TEXTURE_BINDING
          })
        },
        {
          binding: 2,
          resource: this.#defaultSampler
        },
        this.#uniformBinding(0)
      ]
    })

    pass.setBindGroup(0, bindGroup)
    pass.draw(4, 1, 0, 0)

    pass.end()
  }

  #generateMipmaps(encoder, texture, mipmapCount, width, height, colorMode, mipsAlphaScale, mipmapFilter, wrap, hdrUtil) {
    // Each destination level gets its own uniform slot so all levels can be recorded up front.
    // Without per-level alpha scaling every level shares slot 0.
    const hasAlphaScale = mipsAlphaScale != undefined && mipsAlphaScale.length > 0
    const slotForLevel = level => (hasAlphaScale ? level : 0)
    const alphaScaleForLevel = level => (hasAlphaScale ? mipsAlphaScale[Math.min(level - 1, mipsAlphaScale.length - 1)] : 1.0)

    if (hasAlphaScale) {
      for (let level = 1; level < mipmapCount; level++) {
        this.#updateUniformBuffer(level, colorMode, alphaScaleForLevel(level))
      }
    } else {
      this.#updateUniformBuffer(0, colorMode)
    }

    let w = width
    let h = height
    if (this.#useFragmentShader) {
      for (let level = 1; level < mipmapCount; level++) {
        w = Math.max(1, Math.floor(w / 2))
        h = Math.max(1, Math.floor(h / 2))
        this.#generateMipLevelFragmentShader(encoder, texture, level - 1, level, w, h, colorMode, slotForLevel(level), hdrUtil)
      }
    } else {
      const pass = encoder.beginComputePass()
      // The sharp mipmap filter causes fireflies when the filtered alpha is close to 0, so use box instead.
      // The sharp filter also assumes that the levels are half the size of the previous ones, so non power of
      // two images use the box filter, which weights each texel by the area of the footprint that it covers.
      const isPowerOfTwo = n => (n & (n - 1)) === 0
      // HDR data always uses the box filter: the negative lobes of the sharp filter can cause problems with HDR values.
      const useSharp = !hdrUtil && mipmapFilter !== "box" && (colorMode & ColorMode.Alpha) == 0 && isPowerOfTwo(width) && isPowerOfTwo(height)
      const pipeline = hdrUtil ? hdrUtil.mipmap : useSharp ? this.#sharpMipmapPipeline : this.#mipmapPipeline
      const layout = pipeline.getBindGroupLayout(0)
      // Only the sharp filter reads outside of the texture, using the address mode of the sampler.
      const sampler = this.#wrapSamplers[wrap] ?? this.#wrapSamplers.clamp

      pass.setPipeline(pipeline)

      for (let level = 1; level < mipmapCount; level++) {
        w = Math.max(1, Math.floor(w / 2))
        h = Math.max(1, Math.floor(h / 2))
        this.#generateMipLevel(pass, layout, sampler, texture, level - 1, level, w, h, colorMode, slotForLevel(level), hdrUtil)
      }

      pass.end()
    }
  }

  #generateMipLevel(pass, layout, sampler, texture, srcLevel, dstLevel, width, height, colorMode, slot, hdrUtil) {
    const bindGroup = this.#device.createBindGroup({
      layout: layout,
      entries: [
        {
          binding: 0,
          resource: texture.createView({
            baseMipLevel: srcLevel,
            mipLevelCount: 1,
            format: hdrUtil ? "rgba16float" : (colorMode & ColorMode.sRGB) != 0 ? "rgba8unorm-srgb" : "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING
          })
        },
        {
          binding: 1,
          resource: texture.createView({
            baseMipLevel: dstLevel,
            mipLevelCount: 1,
            dimension: "2d",
            format: hdrUtil ? "rgba16float" : "rgba8unorm",
            usage: GPUTextureUsage.STORAGE_BINDING
          })
        },
        {
          binding: 2,
          resource: sampler
        },
        this.#uniformBinding(slot)
      ]
    })

    pass.setBindGroup(0, bindGroup)
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
  }

  #generateMipLevelFragmentShader(encoder, texture, srcLevel, dstLevel, width, height, colorMode, slot, hdrUtil) {
    const format = texture.format + ((colorMode & ColorMode.sRGB) != 0 ? "-srgb" : "")

    const mipmapPipeline = (hdrUtil ? hdrUtil.mipmap : this.#mipmapPipeline)[format]

    const dstView = texture.createView({
      baseMipLevel: dstLevel,
      mipLevelCount: 1,
      dimension: "2d",
      format: format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    })

    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: dstView,
          loadOp: "clear",
          storeOp: "store",
          clearValue: [0, 0, 0, 0]
        }
      ]
    })

    const bindGroup = this.#device.createBindGroup({
      layout: mipmapPipeline.getBindGroupLayout(0),
      entries: [
        {
          binding: 0,
          resource: texture.createView({
            baseMipLevel: srcLevel,
            mipLevelCount: 1,
            format: format,
            usage: GPUTextureUsage.TEXTURE_BINDING
          })
        },
        {
          binding: 2,
          resource: this.#defaultSampler
        },
        this.#uniformBinding(slot)
      ]
    })

    pass.setPipeline(mipmapPipeline)
    pass.setBindGroup(0, bindGroup)
    pass.draw(4, 1, 0, 0)

    pass.end()
  }
}

export default Spark
