// Shared utilities for spark.js and spark-gl.js

export const SparkFormat = {
  ASTC_4x4_RGB: 0,
  ASTC_4x4_RGBA: 1,
  ASTC_4x4_HDR_RGB: 2,
  EAC_R: 3,
  EAC_RG: 4,
  ETC2_RGB: 5,
  BC1_RGB: 6,
  BC4_R: 7,
  BC5_RG: 8,
  BC6H_RGB: 9,
  BC7_RGB: 10,
  BC7_RGBA: 11
}

/**
 * Normalize the cacheTempResources option, which is either a boolean or an object
 * { minSize, allocateMipmaps }. Returns { enabled, minSize, allocateMipmaps }.
 * - minSize: minimum width/height (in texels) cached resources are allocated for; 0 means
 *   "size of the encode that triggers the allocation".
 * - allocateMipmaps: allocate a full mip chain even if the triggering encode has no mipmaps.
 */
export function parseCacheTempResources(option) {
  if (typeof option === "object" && option !== null) {
    const minSize = option.minSize ?? 0
    if (!Number.isInteger(minSize) || minSize < 0) {
      throw new Error(`cacheTempResources.minSize must be a non-negative integer, got ${minSize}`)
    }
    return { enabled: true, minSize, allocateMipmaps: Boolean(option.allocateMipmaps) }
  }
  return { enabled: Boolean(option), minSize: 0, allocateMipmaps: false }
}

// Channel count of each SparkFormat.
const FORMAT_CHANNEL_COUNT = {
  [SparkFormat.ASTC_4x4_RGB]: 3,
  [SparkFormat.ASTC_4x4_RGBA]: 4,
  [SparkFormat.ASTC_4x4_HDR_RGB]: 3,
  [SparkFormat.EAC_R]: 1,
  [SparkFormat.EAC_RG]: 2,
  [SparkFormat.ETC2_RGB]: 3,
  [SparkFormat.BC1_RGB]: 3,
  [SparkFormat.BC4_R]: 1,
  [SparkFormat.BC5_RG]: 2,
  [SparkFormat.BC6H_RGB]: 3,
  [SparkFormat.BC7_RGB]: 3,
  [SparkFormat.BC7_RGBA]: 4
}

const isRGB9E5 = format => format === "rgb9e5" || format === "rgb9e5ufloat"

/** The encode options of an instance created with `codecs: false`. */
export function withoutCodecs(options) {
  if (options.compress === true) {
    throw new Error("compress: true is not available with codecs: false")
  }
  return { ...options, compress: false }
}

/** Whether the options ask for an uncompressed texture. The "rgb9e5" format has no codec. */
export function isUncompressedRequest(options) {
  return options.compress === false || isRGB9E5(options.format)
}

/**
 * Whether an uncompressed texture is HDR, and whether it is packed as rgb9e5 instead of rgba16float.
 * As in the compressed case, HDR formats imply `hdr`.
 */
export function resolveUncompressedHDR(options, channels) {
  const format = options.format ?? "rgb"
  const hdrFormat =
    typeof format === "number" ? format === SparkFormat.BC6H_RGB || format === SparkFormat.ASTC_4x4_HDR_RGB : /hdr|bc6h|ufloat|rgb9e5/.test(format)
  const hdr = Boolean(options.hdr) || hdrFormat
  if (hdr && channels < 3) {
    throw new Error(`Unsupported HDR format: ${format}`)
  }
  const packed = hdr && (isRGB9E5(format) || (Boolean(options.preferLowQuality) && channels === 3))
  return { hdr, packed }
}

// Channel mask for each channel count.
export const CHANNEL_MASKS = [null, "r", "rg", "rgb", "rgba"]

/**
 * Channel count of the `format` option, used when `compress` is false. Accepts the same values as
 * the compressed encoders (other than "auto"), but does not depend on what the device supports.
 */
export function resolveChannelCount(format, formatMap) {
  if (typeof format === "number") return FORMAT_CHANNEL_COUNT[format]
  if (format === "hdr" || isRGB9E5(format)) return 3
  const key = ["bc4-r", "bc5-rg", "bc7-rgb", "bc7-rgba", "astc-rgb", "bc1-rgb", "etc2-rgb", "eac-r"].find(k => k.includes(format))
  return FORMAT_CHANNEL_COUNT[formatMap[format] ?? formatMap[key]]
}

// Generated mip chains stop at 4x4 by default, the size of a compressed block.
const MIN_MIP_SIZE = 4

/** Number of mip levels from width x height down to minSize x minSize (or the nearest level above it). */
export function fullMipmapCount(width, height, minSize = MIN_MIP_SIZE) {
  let count = 1
  let w = width
  let h = height
  while (w > minSize || h > minSize) {
    count++
    w = Math.max(1, Math.floor(w / 2))
    h = Math.max(1, Math.floor(h / 2))
  }
  return count
}

/**
 * Resolve the mip levels of an encode from options.mipmapCount and options.mips/generateMipmaps.
 *
 * `mipmapCount` is the number of levels of the output texture: an explicit count is clamped to
 * the full chain down to 1x1; the default is the chain down to 4x4 with `mips`, else 1.
 * `encodedMipmapCount` is the number of levels this encode writes: all of them with `mips`,
 * otherwise only level 0, leaving the rest for later encodes (see options.outputMipLevel).
 *
 * Returns { mipmapCount, encodedMipmapCount }.
 */
export function resolveMipmapCount(options, width, height, minSize = MIN_MIP_SIZE) {
  const generateMipmaps = Boolean(options.generateMipmaps || options.mips)
  let mipmapCount
  if (options.mipmapCount !== undefined) {
    if (!Number.isInteger(options.mipmapCount) || options.mipmapCount < 1) {
      throw new Error(`mipmapCount must be a positive integer, got ${options.mipmapCount}`)
    }
    mipmapCount = Math.min(options.mipmapCount, fullMipmapCount(width, height, 1))
  } else {
    mipmapCount = generateMipmaps ? fullMipmapCount(width, height, minSize) : 1
  }
  return { mipmapCount, encodedMipmapCount: generateMipmaps ? mipmapCount : 1 }
}

/**
 * Decide whether the caller's output texture receives the encoded result.
 *
 * `existing` describes options.outputTexture as { width, height, mipLevelCount, layerCount,
 * format } (null when none was given; layerCount defaults to 1); `expected` is the resolved
 * encode as { width, height, mipmapCount, encodedMipmapCount, format }.
 *
 * Without `outputMipLevel` and `outputLayer`, the texture is a hint: it is reused only when it
 * matches the texture the encode would allocate exactly (a single layer), otherwise the caller
 * gets a fresh texture. With either option (even 0), the texture is a requirement: level 0 of
 * the encode lands at that mip level of that layer, the texture must be the encode scaled up by
 * that many levels, have room for all the encoded levels and contain the layer, and a mismatch
 * throws.
 *
 * `outputOrigin` ({ x, y }, in texels) writes the encode into a rectangle of the output level
 * instead of the whole level, to fill an atlas. It selects the strict mode too, but the level
 * only has to contain the rectangle: it is not required to be the size of the encode. The origin
 * is in texels of the level selected by outputMipLevel, and has to be aligned to the 4x4 blocks
 * there. The encode cannot generate mipmaps: the levels of an atlas are written one at a time.
 *
 * Returns { reuse, outputMipLevel, outputLayer, outputOriginX, outputOriginY }.
 */
export function resolveOutputTexture(options, existing, expected) {
  const outputMipLevel = options.outputMipLevel ?? 0
  const outputLayer = options.outputLayer ?? 0
  const origin = options.outputOrigin
  const strict = options.outputMipLevel !== undefined || options.outputLayer !== undefined || origin !== undefined
  if (!Number.isInteger(outputMipLevel) || outputMipLevel < 0) {
    throw new Error(`outputMipLevel must be a non-negative integer, got ${outputMipLevel}`)
  }
  if (!Number.isInteger(outputLayer) || outputLayer < 0) {
    throw new Error(`outputLayer must be a non-negative integer, got ${outputLayer}`)
  }
  let outputOriginX = 0
  let outputOriginY = 0
  if (origin !== undefined) {
    if (origin === null || typeof origin !== "object" || Array.isArray(origin)) {
      throw new Error("outputOrigin must be an object with x and y")
    }
    outputOriginX = origin.x ?? 0
    outputOriginY = origin.y ?? 0
    for (const [name, value] of [
      ["x", outputOriginX],
      ["y", outputOriginY]
    ]) {
      if (!Number.isInteger(value) || value < 0) {
        throw new Error(`outputOrigin.${name} must be a non-negative integer, got ${value}`)
      }
      if (value % 4 !== 0) {
        throw new Error(`outputOrigin.${name} must be a multiple of the block size (4), got ${value}`)
      }
    }
    if (expected.encodedMipmapCount > 1) {
      throw new Error("outputOrigin cannot be combined with mipmap generation: encode each level with its own outputMipLevel and outputOrigin")
    }
  }
  if (strict && !existing) {
    const name = origin !== undefined ? "outputOrigin" : options.outputMipLevel !== undefined ? "outputMipLevel" : "outputLayer"
    throw new Error(`${name} requires an outputTexture`)
  }

  const layerCount = existing?.layerCount ?? 1
  const levelWidth = existing ? Math.max(1, existing.width >> outputMipLevel) : 0
  const levelHeight = existing ? Math.max(1, existing.height >> outputMipLevel) : 0
  const fits =
    origin !== undefined
      ? levelWidth >= outputOriginX + expected.width && levelHeight >= outputOriginY + expected.height
      : levelWidth === expected.width && levelHeight === expected.height
  const reuse =
    Boolean(existing) &&
    existing.format === expected.format &&
    fits &&
    (strict
      ? existing.mipLevelCount >= outputMipLevel + expected.encodedMipmapCount && layerCount > outputLayer
      : existing.mipLevelCount === expected.mipmapCount && layerCount === 1)

  if (strict && !reuse) {
    const rect =
      origin !== undefined
        ? `contain the ${expected.width}x${expected.height} rectangle at (${outputOriginX}, ${outputOriginY})`
        : `be ${expected.width}x${expected.height}`
    throw new Error(
      `outputTexture does not fit the encode: mip level ${outputMipLevel} of layer ${outputLayer} must ${rect} ` +
        `in format ${expected.format} with at least ` +
        `${expected.encodedMipmapCount} levels below it, got a ${existing.width}x${existing.height} ` +
        `${existing.format} texture with ${existing.mipLevelCount} levels and ${layerCount} layers`
    )
  }
  return { reuse, outputMipLevel, outputLayer, outputOriginX, outputOriginY }
}

export function assert(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

export function isIOS() {
  return (
    ["iPad Simulator", "iPhone Simulator", "iPod Simulator", "iPad", "iPhone", "iPod"].includes(navigator.platform) ||
    // iPad on iOS 13 detection
    (navigator.userAgent.includes("Mac") && "ontouchend" in document)
  )
}

export function getSafariVersion() {
  const ua = navigator.userAgent
  // Safari detection: must contain "Safari/" but NOT "Chrome" or "Chromium"
  // Chrome's UA: "...Chrome/xxx Safari/xxx"
  // Safari's UA: "...Safari/xxx" (without Chrome)
  if (ua.includes("Chrome") || ua.includes("Chromium")) {
    return null
  }
  const match = ua.match(/Safari\/(\d+(\.\d+)?)/)
  return match && parseFloat(match[1])
}

export function getFirefoxVersion() {
  const match = navigator.userAgent.match(/Firefox\/(\d+(\.\d+)?)/)
  return match && parseFloat(match[1])
}

// For the rationale behind the image loding code see:
// https://www.ludicon.com/castano/blog/2026/05/image-loading-on-the-web/

const webkitVersion = getSafariVersion()

// Safari 18.2 (Tahoe) introduced support for SVG in copyExternalImageToTexture
const SAFARI_TAHOE_VERSION = 619.1 // Safari 18.2
const needsSvgImageBitmapWorkaround = webkitVersion && webkitVersion < SAFARI_TAHOE_VERSION

// Safari always prefers image element over image bitmap.
// @@ Does this handle RGBA images correctly?
const useImageElement = webkitVersion

// Prefer ImageDecoder wherever it exists (Chrome, Firefox 133+): it is the only API that
// decodes off the main thread in Firefox (3-5x faster than createImageBitmap there) and it
// ties createImageBitmap in Chrome (see bench/). Safari is handled by useImageElement above.
// loadImageDecoder falls back to createImageBitmap per image type via isTypeSupported.
const useImageDecoder = typeof ImageDecoder !== "undefined"

export function isSvgUrl(url) {
  return /\.svg(?:$|\?)/i.test(url) || /^data:image\/svg\+xml[,;]/i.test(url)
}

const MIME_FROM_EXT = {
  avif: "image/avif",
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif"
}

function mimeTypeFromUrl(url) {
  const ext = url.split("?")[0].split("#")[0].split(".").pop()?.toLowerCase()
  return MIME_FROM_EXT[ext]
}

export async function loadImageDecoder(url) {
  const res = await fetch(url, { mode: "cors" })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)

  const contentType = res.headers.get("Content-Type")?.split(";")[0].trim()
  const mimeType = contentType || mimeTypeFromUrl(url)

  if (!mimeType || !(await ImageDecoder.isTypeSupported(mimeType))) {
    // Fall back to createImageBitmap when ImageDecoder can't handle the type.
    const blob = await res.blob()
    return createImageBitmap(blob, {
      imageOrientation: "none",
      colorSpaceConversion: "none",
      premultiplyAlpha: "none"
    })
  }

  const decoder = new ImageDecoder({
    data: res.body,
    type: mimeType,
    colorSpaceConversion: "none",
    preferAnimation: false
  })

  try {
    // Returns a VideoFrame; caller is responsible for calling .close() on it.
    const { image } = await decoder.decode({ frameIndex: 0, completeFramesOnly: true })
    return image
  } finally {
    decoder.close()
  }
}

export function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.decoding = "async" // hint to decode off the main thread when possible
    img.onload = () => resolve(img) // returns HTMLImageElement
    img.onerror = reject
    img.src = url
  })
}

export async function loadImageBitmap(url) {
  const res = await fetch(url, { mode: "cors" })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const blob = await res.blob()

  // Note: createImageBitmap doesn't support image/svg+xml
  return createImageBitmap(blob, {
    imageOrientation: "none",
    colorSpaceConversion: "none",
    premultiplyAlpha: "none"
  })
}

async function convertImageElementToImageBitmap(img) {
  // Render HTMLImageElement to canvas, then create ImageBitmap
  const canvas = document.createElement("canvas")
  canvas.width = img.naturalWidth || img.width
  canvas.height = img.naturalHeight || img.height
  const ctx = canvas.getContext("2d")
  ctx.drawImage(img, 0, 0)

  // Convert canvas to ImageBitmap
  return createImageBitmap(canvas)
}

export async function loadImage(url) {
  const isSvg = isSvgUrl(url)

  if (isSvg && needsSvgImageBitmapWorkaround) {
    // Older Safari: load SVG as HTMLImageElement, then convert to ImageBitmap
    const img = await loadImageElement(url)
    return convertImageElementToImageBitmap(img)
  } else if (isSvg || useImageElement) {
    return loadImageElement(url)
  } else if (useImageDecoder) {
    return loadImageDecoder(url)
  } else {
    return loadImageBitmap(url)
  }
}

// Decode a Blob to either a VideoFrame (via ImageDecoder) or an ImageBitmap. Mirrors the
// dispatch in loadImageDecoder/loadImageBitmap but skips the fetch since the bytes are in hand.
// Caller owns the returned object (close() it when done).
export async function loadImageFromBlob(blob) {
  if (useImageDecoder && blob.type && (await ImageDecoder.isTypeSupported(blob.type))) {
    const decoder = new ImageDecoder({
      data: blob.stream(),
      type: blob.type,
      colorSpaceConversion: "none",
      preferAnimation: false
    })
    try {
      const { image } = await decoder.decode({ frameIndex: 0, completeFramesOnly: true })
      return image
    } finally {
      decoder.close()
    }
  }
  return createImageBitmap(blob, {
    imageOrientation: "none",
    colorSpaceConversion: "none",
    premultiplyAlpha: "none"
  })
}
