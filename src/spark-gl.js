// WebGL implementation of spark.js texture compression API
import glslShaders from "./shaders/glsl-shaders.js"
import { showDefaultAttribution } from "./attribution.js"
import {
  assert,
  loadImage,
  loadImageFromBlob,
  parseCacheTempResources,
  resolveOutputTexture,
  resolveMipmapCount,
  fullMipmapCount,
  resolveChannelCount,
  SparkFormat,
  isUncompressedRequest,
  withoutCodecs,
  resolveUncompressedHDR
} from "./utils.js"

const SparkFormatName = [
  /* 0  */ "astc-4x4-rgb",
  /* 1  */ "astc-4x4-rgba",
  /* 2  */ "astc-4x4-hdr-rgb",
  /* 3  */ "eac-r",
  /* 4  */ "eac-rg",
  /* 5  */ "etc2-rgb",
  /* 6  */ "bc1-rgb",
  /* 7  */ "bc4-r",
  /* 8  */ "bc5-rg",
  /* 9  */ "bc6h-rgb",
  /* 10 */ "bc7-rgb",
  /* 11 */ "bc7-rgba"
]

const SparkShaderFiles = [
  /* 0  */ "spark_astc_rgb.glsl",
  /* 1  */ "spark_astc_rgba.glsl",
  /* 2  */ "spark_astc_hdr_rgb.glsl",
  /* 3  */ "spark_eac_r.glsl",
  /* 4  */ "spark_eac_rg.glsl",
  /* 5  */ "spark_etc2_rgb.glsl",
  /* 6  */ "spark_bc1_rgb.glsl",
  /* 7  */ "spark_bc4_r.glsl",
  /* 8  */ "spark_bc5_rg.glsl",
  /* 9  */ "spark_bc6h_rgb.glsl",
  /* 10 */ "spark_bc7_rgb.glsl",
  /* 11 */ "spark_bc7_rgba.glsl"
]

// prettier-ignore
const SparkBlockSize = [
  /* 0  */ 16,
  /* 1  */ 16,
  /* 2  */ 16,
  /* 3  */ 8,
  /* 4  */ 16,
  /* 5  */ 8,
  /* 6  */ 8,
  /* 7  */ 8,
  /* 8  */ 16,
  /* 9  */ 16,
  /* 10 */ 16,
  /* 11 */ 16
]

function isFormatHDR(format) {
  return format == SparkFormat.BC6H_RGB || format == SparkFormat.ASTC_4x4_HDR_RGB
}

function isFormatAlpha(format) {
  return format == SparkFormat.ASTC_4x4_RGBA || format == SparkFormat.BC7_RGBA
}

// Color modes of the mipmap shader.
const ColorMode = {
  Linear: 0,
  sRGB: 1,
  Alpha: 2,
  Normal: 4
}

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

// GL format constants
const GL_COMPRESSED_RGBA_ASTC_4x4_KHR = 0x93b0
const GL_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR = 0x93d0
const GL_COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT = 0x8e8f
const GL_COMPRESSED_RGBA_BPTC_UNORM = 0x8e8c
const GL_COMPRESSED_SRGB_ALPHA_BPTC_UNORM = 0x8e8d
const GL_COMPRESSED_RGB_S3TC_DXT1_EXT = 0x83f0
const GL_COMPRESSED_SRGB_S3TC_DXT1_EXT = 0x8c4c
const GL_COMPRESSED_RED_RGTC1 = 0x8dbb
const GL_COMPRESSED_RG_RGTC2 = 0x8dbd
const GL_COMPRESSED_RGB8_ETC2 = 0x9274
const GL_COMPRESSED_SRGB8_ETC2 = 0x9275
const GL_COMPRESSED_R11_EAC = 0x9270
const GL_COMPRESSED_RG11_EAC = 0x9272

// GL internal format for render targets
const GL_RGBA32UI = 0x8d70
const GL_RGBA16UI = 0x8d76

const SparkGLFormats = [
  /* 0  */ [GL_COMPRESSED_RGBA_ASTC_4x4_KHR, GL_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR],
  /* 1  */ [GL_COMPRESSED_RGBA_ASTC_4x4_KHR, GL_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR],
  // There is no separate GL format for ASTC HDR, the same format holds LDR and HDR blocks.
  /* 2  */ [GL_COMPRESSED_RGBA_ASTC_4x4_KHR, GL_COMPRESSED_RGBA_ASTC_4x4_KHR],
  /* 3  */ [GL_COMPRESSED_R11_EAC, GL_COMPRESSED_R11_EAC],
  /* 4  */ [GL_COMPRESSED_RG11_EAC, GL_COMPRESSED_RG11_EAC],
  /* 5  */ [GL_COMPRESSED_RGB8_ETC2, GL_COMPRESSED_SRGB8_ETC2],
  /* 6  */ [GL_COMPRESSED_RGB_S3TC_DXT1_EXT, GL_COMPRESSED_SRGB_S3TC_DXT1_EXT],
  /* 7  */ [GL_COMPRESSED_RED_RGTC1, GL_COMPRESSED_RED_RGTC1],
  /* 8  */ [GL_COMPRESSED_RG_RGTC2, GL_COMPRESSED_RG_RGTC2],
  /* 9  */ [GL_COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT, GL_COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT],
  /* 10 */ [GL_COMPRESSED_RGBA_BPTC_UNORM, GL_COMPRESSED_SRGB_ALPHA_BPTC_UNORM],
  /* 11 */ [GL_COMPRESSED_RGBA_BPTC_UNORM, GL_COMPRESSED_SRGB_ALPHA_BPTC_UNORM]
]

const SparkGLUintFormats = [
  /* 0  */ GL_RGBA32UI,
  /* 1  */ GL_RGBA32UI,
  /* 2  */ GL_RGBA32UI,
  /* 3  */ GL_RGBA16UI,
  /* 4  */ GL_RGBA32UI,
  /* 5  */ GL_RGBA16UI,
  /* 6  */ GL_RGBA16UI,
  /* 7  */ GL_RGBA16UI,
  /* 8  */ GL_RGBA32UI,
  /* 9  */ GL_RGBA32UI,
  /* 10 */ GL_RGBA32UI,
  /* 11 */ GL_RGBA32UI
]

// Output formats when `compress` is false. There is no three channel format, so rgb is stored as rgba.
const GL_R8 = 0x8229
const GL_RG8 = 0x822b
const GL_RGBA8 = 0x8058
const GL_SRGB8_ALPHA8 = 0x8c43
const GL_RED = 0x1903
const GL_RG = 0x8227
const GL_RGBA = 0x1908
const GL_RGB = 0x1907
const GL_RGBA16F = 0x881a
const GL_RGB9_E5 = 0x8c3d
const GL_HALF_FLOAT = 0x140b
const GL_UNSIGNED_BYTE = 0x1401
const GL_UNSIGNED_INT_5_9_9_9_REV = 0x8c3e

function uncompressedFormat(options, channels) {
  const { hdr, packed } = resolveUncompressedHDR(options, channels)
  const srgb = !hdr && channels >= 3 && Boolean(options.srgb || options.format?.endsWith?.("srgb"))
  const format = (internalFormat, transferFormat, type, sparkFormat, texelSize) => ({
    internalFormat,
    transferFormat,
    type,
    sparkFormat,
    texelSize,
    hdr,
    packed,
    srgb
  })
  if (packed) return format(GL_RGB9_E5, GL_RGB, GL_UNSIGNED_INT_5_9_9_9_REV, "rgb9e5", 4)
  if (hdr) return format(GL_RGBA16F, GL_RGBA, GL_HALF_FLOAT, "rgba16f", 8)
  if (channels === 1) return format(GL_R8, GL_RED, GL_UNSIGNED_BYTE, "r8", 1)
  if (channels === 2) return format(GL_RG8, GL_RG, GL_UNSIGNED_BYTE, "rg8", 2)
  return format(srgb ? GL_SRGB8_ALPHA8 : GL_RGBA8, GL_RGBA, GL_UNSIGNED_BYTE, "rgba8", 4)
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
  "astc-rgb": SparkFormat.ASTC_4x4_RGB,
  "astc-rgba": SparkFormat.ASTC_4x4_RGBA,
  bc6h: SparkFormat.BC6H_RGB,
  "astc-hdr-rgb": SparkFormat.ASTC_4x4_HDR_RGB
})

function detectWebGLFormats(gl, verbose = false) {
  const supportedFormats = new Set()

  // Debug: Print all available extensions
  if (verbose) {
    const availableExtensions = gl.getSupportedExtensions()
    console.log("Available WebGL extensions:")
    if (availableExtensions) {
      availableExtensions.sort().forEach(ext => {
        console.log(`  ${ext}`)
      })
    }
    console.log(`Total: ${availableExtensions ? availableExtensions.length : 0} extensions`)
    console.log("")
  }

  // The HDR formats need a source texture and mipmaps in a float format, which have to be renderable.
  const floatRenderable = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))

  // Check for BC (desktop) formats
  const bcExt = gl.getExtension("EXT_texture_compression_bptc") || gl.getExtension("WEBGL_texture_compression_bptc")
  if (bcExt) {
    supportedFormats.add(SparkFormat.BC7_RGB)
    supportedFormats.add(SparkFormat.BC7_RGBA)
    if (floatRenderable) supportedFormats.add(SparkFormat.BC6H_RGB)
  }

  const s3tcExt = gl.getExtension("WEBGL_compressed_texture_s3tc")
  const s3tcSrgbExt = gl.getExtension("WEBGL_compressed_texture_s3tc_srgb")
  if (s3tcExt || s3tcSrgbExt) {
    supportedFormats.add(SparkFormat.BC1_RGB)
  }

  const rgtcExt = gl.getExtension("EXT_texture_compression_rgtc")
  if (rgtcExt) {
    supportedFormats.add(SparkFormat.BC4_R)
    supportedFormats.add(SparkFormat.BC5_RG)
  }

  // Check for ETC2 (mobile) formats
  const etc2Ext = gl.getExtension("WEBGL_compressed_texture_etc")
  if (etc2Ext) {
    supportedFormats.add(SparkFormat.ETC2_RGB)
    supportedFormats.add(SparkFormat.EAC_R)
    supportedFormats.add(SparkFormat.EAC_RG)
  }

  // Check for ASTC formats
  const astcExt = gl.getExtension("WEBGL_compressed_texture_astc")
  if (astcExt) {
    supportedFormats.add(SparkFormat.ASTC_4x4_RGB)
    supportedFormats.add(SparkFormat.ASTC_4x4_RGBA)
    // Unlike WebGPU, WebGL reports whether the HDR profile is supported.
    if (floatRenderable && astcExt.getSupportedProfiles?.().includes("hdr")) {
      supportedFormats.add(SparkFormat.ASTC_4x4_HDR_RGB)
    }
  }

  if (verbose) {
    console.log("Supported compression formats:")
    const formatNames = Array.from(supportedFormats)
      .map(format => SparkFormatName[format])
      .filter(Boolean)
    formatNames.forEach(name => {
      console.log(`  ${name}`)
    })
    console.log(`Total: ${formatNames.length} formats`)
    console.log("")
  }

  return supportedFormats
}

// The HDR shaders read float textures, so their samplers need full precision. The default for sampler2D is lowp.
async function loadShaderSource(shaderFile, highpSamplers = false) {
  const loader = glslShaders[shaderFile]
  if (!loader) {
    throw new Error(`Shader not found: ${shaderFile}`)
  }
  let shaderCode = await loader()

  // Add GLSL ES 3.00 header with precision qualifiers
  const prefix = `#version 300 es
precision highp float;
precision highp int;
${highpSamplers ? "precision highp sampler2D;\n" : ""}`
  shaderCode = prefix + shaderCode

  return shaderCode
}

const VERTEX_SHADER_SOURCE = `#version 300 es
void main() {
    vec2 uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
`

// Copies a level of an RGBA8 texture that holds sRGB values into an sRGB render target. The target
// encodes what the shader writes, so the shader decodes. A blit cannot do this, and uploads from a
// pixel buffer to SRGB8_ALPHA8 textures apply an extra encode in ANGLE's Metal backend.
const SRGB_COPY_SHADER_SOURCE = `#version 300 es
precision highp float;
uniform sampler2D uSrc; // The level to copy is TEXTURE_BASE_LEVEL.
uniform ivec2 uOffset; // Position of the destination rectangle.
out vec4 fragColor;

void main() {
    vec4 c = texelFetch(uSrc, ivec2(gl_FragCoord.xy) - uOffset, 0);
    vec3 linear = mix(pow((c.rgb + 0.055) * (1.0 / 1.055), vec3(2.4)), c.rgb * (1.0 / 12.92), lessThanEqual(c.rgb, vec3(0.04045)));
    fragColor = vec4(linear, c.a);
}
`

function createShader(gl, type, source, validate) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)

  if (validate && !gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`Shader compilation failed: ${info}`)
  }

  return shader
}

function createProgram(gl, vertexShader, fragmentShader, validate) {
  const program = gl.createProgram()
  gl.attachShader(program, vertexShader)
  gl.attachShader(program, fragmentShader)
  gl.linkProgram(program)

  if (validate && !gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(`Program linking failed: ${info}`)
  }

  return program
}

// Let's not waste time generating mips below this size:

export class SparkGL {
  #gl
  #supportedFormats
  #codecs
  #programs = []
  #mipmapProgram = null // Promise of { program, uniforms }, see #loadMipmapProgram.
  #hdrMipmapProgram = null // The same for float textures.
  #srgbCopyProgram = null
  #packProgram = null
  #disposed = false
  #verbose = false
  #validateShaders = false
  #encodeCounter = 0
  #fullscreenVertexShader
  #cacheTempResources = false
  #cacheMinSize = 0 // Minimum width/height cached resources are allocated for
  #cacheAllocateMipmaps = false // Allocate a full mip chain for cached resources
  // Cached temporary resources for encodeTexture
  #cachedBuffer = null
  #cachedBufferSize = 0
  #cachedTexture8 = null // For 8-byte per block formats
  #cachedTexture8Width = 0
  #cachedTexture8Height = 0
  #cachedTexture16 = null // For 16-byte per block formats
  #cachedTexture16Width = 0
  #cachedTexture16Height = 0
  #cachedFbo = null
  #cachedSrcTexture = null // RGBA8 copy of the source image
  #cachedSrcWidth = 0
  #cachedSrcHeight = 0
  #cachedSrcMipLevelCount = 0
  #cachedSrcHdr = false // The cached source texture is RGBA16F instead of RGBA8

  constructor(gl, options = {}) {
    if (!gl) {
      throw new Error("WebGL2 context is required")
    }
    this.#gl = gl
    this.#verbose = options.verbose ?? false
    this.#validateShaders = options.validateShaders ?? false
    const cache = parseCacheTempResources(options.cacheTempResources)
    this.#cacheTempResources = cache.enabled
    this.#cacheMinSize = Math.min(cache.minSize, gl.getParameter(gl.MAX_TEXTURE_SIZE))
    this.#cacheAllocateMipmaps = cache.allocateMipmaps
    this.#codecs = options.codecs ?? true
    this.#supportedFormats = this.#codecs ? detectWebGLFormats(gl, this.#verbose) : new Set()

    // Handle preload option
    if (options.preload) {
      this.#preloadShaders(options.preload)
    }
  }
  async dispose() {
    const gl = this.#gl
    this.#disposed = true

    // Clean up cached temporary resources
    this.freeTempResources()

    // #programs holds promises (see #loadProgram), so a program may still be compiling.
    // Wait for each one before deleting it, and ignore rejected loads: a shader that failed
    // to compile has nothing to delete and already reported its error to the caller.
    const programs = this.#programs
    this.#programs = []
    for (const entry of programs) {
      if (!entry) continue
      try {
        const program = await entry
        gl.deleteProgram(program)
      } catch {
        // Nothing to delete.
      }
    }

    for (const mipmapProgram of [this.#mipmapProgram, this.#hdrMipmapProgram]) {
      if (!mipmapProgram) continue
      try {
        gl.deleteProgram((await mipmapProgram).program)
      } catch {
        // Nothing to delete.
      }
    }
    this.#mipmapProgram = null
    this.#hdrMipmapProgram = null

    if (this.#packProgram) {
      gl.deleteProgram(this.#packProgram)
      this.#packProgram = null
    }

    if (this.#srgbCopyProgram) {
      gl.deleteProgram(this.#srgbCopyProgram.program)
      this.#srgbCopyProgram = null
    }

    if (this.#fullscreenVertexShader) {
      gl.deleteShader(this.#fullscreenVertexShader)
      this.#fullscreenVertexShader = null
    }
  }

  /**
   * Initialize the encoder by detecting available compression formats.
   * @param {WebGL2RenderingContext} gl - WebGL2 context.
   * @param {Object} options - Encoder options.
   * @param {boolean|string[]} options.preload - Whether to preload all encoder pipelines, or an array of format names to preload (false by default).
   * @param {boolean} options.codecs - Whether the Spark codecs can be used (true by default). When false, textures are
   *   never compressed, no codec is loaded, and the attribution is not displayed.
   * @param {boolean} options.attribution - Whether to display the "Powered by spark.js" link in the page (true by default,
   *   unless `codecs` is false).
   * @param {boolean} options.verbose - Whether to enable verbose logging (false by default).
   * @param {boolean} options.cacheTempResources - Whether to cache temporary resources for reuse across encodeTexture calls (false by default).
   * @returns {SparkGL} A new SparkGL instance.
   */
  static create(gl, options = {}) {
    const instance = new SparkGL(gl, options)
    if (options.attribution ?? options.codecs !== false) showDefaultAttribution()
    return instance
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

  async #preloadShaders(preload) {
    let formatsToLoad
    if (Array.isArray(preload)) {
      formatsToLoad = preload.map(n => this.#getPreferredFormat(n, false))
    } else {
      formatsToLoad = this.#supportedFormats
    }

    // The mipmap program is needed by every encode that generates mipmaps.
    this.#loadMipmapProgram().catch(err => {
      console.error("Failed to preload the mipmap program:", err)
    })
    if ([...formatsToLoad].some(format => format !== undefined && isFormatHDR(format))) {
      this.#loadMipmapProgram(true).catch(err => {
        console.error("Failed to preload the HDR mipmap program:", err)
      })
    }

    // Kick off parallel compilation
    for (const format of formatsToLoad) {
      if (format !== undefined && !this.#programs[format]) {
        // Don't await and or validate. Let them load and compile in the background.
        this.#loadProgram(format).catch(err => {
          console.error(`Failed to preload program for format ${SparkFormatName[format]}:`, err)
        })
      }
    }
  }

  getSupportedFormats() {
    return Array.from(this.#supportedFormats)
      .map(format => SparkFormatName[format])
      .filter(Boolean)
  }

  isFormatSupported(format) {
    const sparkFormat = typeof format === "string" ? SparkFormatMap[format] : format
    return this.#supportedFormats.has(sparkFormat)
  }

  /**
   * Returns the format that `encodeTexture` would produce for the given options, without encoding anything.
   *
   * Use it to allocate an output texture (such as a texture array or cube map) before the first encode.
   * Accepts the same `format`, `preferLowQuality` and `srgb` options as `encodeTexture`.
   *
   * @param {Object} [options]
   * @param {string|number} [options.format="rgb"]
   * @param {boolean} [options.preferLowQuality=false]
   * @param {boolean} [options.srgb=false]
   * @param {boolean} [options.hdr=false] Select an HDR format (BC6H or ASTC HDR) instead of an LDR one.
   * @returns {{format: number, sparkFormat: string, srgb: boolean, blockSize: number}}
   *          The WebGL internal format, the Spark format name, whether it is sRGB, and the bytes per 4x4 block.
   */
  resolveFormat(options = {}) {
    if (!this.#codecs) options = withoutCodecs(options)
    const formatOption = options.format ?? "rgb"
    if (isUncompressedRequest(options)) {
      const channels = this.#resolveUncompressedChannelCount(options)
      const { internalFormat, sparkFormat, texelSize, srgb } = uncompressedFormat(options, channels)
      return { format: internalFormat, sparkFormat, srgb, blockSize: 16 * texelSize }
    }
    let format
    if (typeof formatOption === "string") {
      format = this.#getPreferredFormat(formatOption, options.preferLowQuality, !!options.hdr)
      if (format === undefined) {
        throw new Error(options.hdr || formatOption == "hdr" ? `Unsupported HDR format: ${formatOption}` : `Unsupported format: ${formatOption}`)
      }
    } else {
      format = formatOption
      if (!this.#supportedFormats.has(format)) {
        throw new Error(`Format not supported: ${SparkFormatName[format]}`)
      }
    }
    const srgb = !!((options.srgb || options.format?.endsWith?.("srgb")) && SparkFormatIsRGB[format])
    const glFormatPair = SparkGLFormats[format]
    return {
      format: glFormatPair ? (srgb ? glFormatPair[1] : glFormatPair[0]) : null,
      sparkFormat: SparkFormatName[format],
      srgb,
      blockSize: SparkBlockSize[format]
    }
  }

  /**
   * Free cached temporary resources used by encodeTexture.
   * Call this when you're done encoding textures to free up GPU memory.
   */
  freeTempResources() {
    const gl = this.#gl

    if (this.#cachedBuffer) {
      gl.deleteBuffer(this.#cachedBuffer)
      this.#cachedBuffer = null
      this.#cachedBufferSize = 0
    }

    if (this.#cachedTexture8) {
      gl.deleteTexture(this.#cachedTexture8)
      this.#cachedTexture8 = null
      this.#cachedTexture8Width = 0
      this.#cachedTexture8Height = 0
    }

    if (this.#cachedTexture16) {
      gl.deleteTexture(this.#cachedTexture16)
      this.#cachedTexture16 = null
      this.#cachedTexture16Width = 0
      this.#cachedTexture16Height = 0
    }

    if (this.#cachedFbo) {
      gl.deleteFramebuffer(this.#cachedFbo)
      this.#cachedFbo = null
    }

    if (this.#cachedSrcTexture) {
      gl.deleteTexture(this.#cachedSrcTexture)
      this.#cachedSrcTexture = null
      this.#cachedSrcWidth = 0
      this.#cachedSrcHeight = 0
      this.#cachedSrcMipLevelCount = 0
      this.#cachedSrcHdr = false
    }
  }

  #isFormatSupported(format) {
    return this.#supportedFormats.has(format)
  }

  #getPreferredFormat(format, preferLowQuality = false, hdr = false) {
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

    return undefined
  }

  #loadProgram(format) {
    if (this.#programs[format]) {
      return this.#programs[format]
    }

    const programPromise = (async () => {
      const message = "Loading program for format: " + SparkFormatName[format]
      this.#time(message)

      const gl = this.#gl
      const shaderFile = SparkShaderFiles[format]

      if (!this.#fullscreenVertexShader) {
        this.#fullscreenVertexShader = createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE, this.#validateShaders)
      }

      const fragmentShaderSource = await loadShaderSource(shaderFile, isFormatHDR(format))

      // dispose() may have run while the source was loading; the vertex shader is gone.
      if (this.#disposed) {
        throw new Error("SparkGL was disposed while loading program for format: " + SparkFormatName[format])
      }

      const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource, this.#validateShaders)
      const program = createProgram(gl, this.#fullscreenVertexShader, fragmentShader, this.#validateShaders)
      gl.deleteShader(fragmentShader)

      this.#timeEnd(message)

      return program
    })()

    this.#programs[format] = programPromise
    return programPromise
  }

  // The program that generates the mip levels of the source texture.
  #loadMipmapProgram(hdr = false) {
    if (hdr ? this.#hdrMipmapProgram : this.#mipmapProgram) {
      return hdr ? this.#hdrMipmapProgram : this.#mipmapProgram
    }

    const programPromise = (async () => {
      const gl = this.#gl

      if (!this.#fullscreenVertexShader) {
        this.#fullscreenVertexShader = createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE, this.#validateShaders)
      }

      const fragmentShaderSource = await loadShaderSource("mipmap.glsl", hdr)

      // dispose() may have run while the source was loading; the vertex shader is gone.
      if (this.#disposed) {
        throw new Error("SparkGL was disposed while loading the mipmap program")
      }

      const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource, this.#validateShaders)
      const program = createProgram(gl, this.#fullscreenVertexShader, fragmentShader, this.#validateShaders)
      gl.deleteShader(fragmentShader)

      return {
        program,
        uniforms: {
          src: gl.getUniformLocation(program, "uSrc"),
          colorMode: gl.getUniformLocation(program, "uColorMode"),
          filter: gl.getUniformLocation(program, "uFilter"),
          wrap: gl.getUniformLocation(program, "uWrap"),
          alphaScale: gl.getUniformLocation(program, "uAlphaScale")
        }
      }
    })()

    if (hdr) this.#hdrMipmapProgram = programPromise
    else this.#mipmapProgram = programPromise
    return programPromise
  }

  async #loadPackProgram() {
    if (!this.#packProgram) {
      const source = await loadShaderSource("rgb9e5.glsl")
      const gl = this.#gl
      if (this.#disposed) {
        throw new Error("SparkGL was disposed while encoding")
      }
      // A concurrent encode may have created it while the source was loading.
      if (!this.#packProgram) {
        if (!this.#fullscreenVertexShader) {
          this.#fullscreenVertexShader = createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE, this.#validateShaders)
        }
        const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, source, this.#validateShaders)
        this.#packProgram = createProgram(gl, this.#fullscreenVertexShader, fragmentShader, this.#validateShaders)
        gl.deleteShader(fragmentShader)
      }
    }
    return this.#packProgram
  }

  // Pack the mip levels of an RGBA16F texture into the RGB9_E5 output. Each level is rendered into an
  // RGBA8 texture, read into a pixel buffer, and uploaded from it.
  #packLevels(program, source, fbo, mipmapCount, width, height, output) {
    const gl = this.#gl
    const { texture, target, faceTarget, outputMipLevel, outputLayer, outputOriginX: x, outputOriginY: y } = output

    const renderTarget = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, renderTarget)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
    gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_COPY)
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer)

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, renderTarget, 0)
    gl.useProgram(program) // uSrc is left at its default, texture unit 0.

    for (let level = 0; level < mipmapCount; level++) {
      const w = Math.max(1, width >> level)
      const h = Math.max(1, height >> level)
      gl.bindTexture(gl.TEXTURE_2D, source)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, level)
      gl.viewport(0, 0, w, h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0)

      gl.bindTexture(target, texture)
      if (target === gl.TEXTURE_2D_ARRAY) {
        gl.texSubImage3D(target, outputMipLevel + level, x, y, outputLayer, w, h, 1, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, 0)
      } else {
        gl.texSubImage2D(faceTarget, outputMipLevel + level, x, y, w, h, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, 0)
      }
    }

    gl.bindTexture(gl.TEXTURE_2D, source)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null)
    gl.deleteBuffer(buffer)
    gl.deleteTexture(renderTarget)
  }

  #loadSrgbCopyProgram() {
    if (!this.#srgbCopyProgram) {
      const gl = this.#gl
      if (!this.#fullscreenVertexShader) {
        this.#fullscreenVertexShader = createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE, this.#validateShaders)
      }
      const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, SRGB_COPY_SHADER_SOURCE, this.#validateShaders)
      const program = createProgram(gl, this.#fullscreenVertexShader, fragmentShader, this.#validateShaders)
      gl.deleteShader(fragmentShader)
      this.#srgbCopyProgram = { program, offset: gl.getUniformLocation(program, "uOffset") }
    }
    return this.#srgbCopyProgram
  }

  // Generate the mip levels 1 to mipmapCount - 1 of an RGBA8 (or RGBA16F, for HDR) texture from level 0, one level at a time.
  // The filter decodes sRGB colors and works in linear space, which gl.generateMipmap does not.
  // The caller saves and restores the GL state. The framebuffer is bound and left bound.
  #generateMipmaps(mipmapProgram, fbo, texture, width, height, mipmapCount, colorMode, mipmapFilter, wrapMode, mipsAlphaScale, hdr) {
    const gl = this.#gl
    const { program, uniforms } = mipmapProgram

    // The sharp mipmap filter causes fireflies when the filtered alpha is close to 0, so use box instead.
    // The sharp filter also assumes that the levels are half the size of the previous ones, so non power of
    // two images use the box filter, which weights each texel by the area of the footprint that it covers.
    const isPowerOfTwo = n => (n & (n - 1)) === 0
    // HDR data always uses the box filter: the negative lobes of the sharp filter can cause problems with HDR values.
    const useSharp = !hdr && mipmapFilter !== "box" && (colorMode & ColorMode.Alpha) == 0 && isPowerOfTwo(width) && isPowerOfTwo(height)

    const hasAlphaScale = mipsAlphaScale != undefined && mipsAlphaScale.length > 0

    gl.useProgram(program)
    gl.uniform1i(uniforms.src, 0)
    gl.uniform1i(uniforms.colorMode, colorMode)
    gl.uniform1i(uniforms.filter, useSharp ? 1 : 0)
    // Only the sharp filter reads outside of the texture. The values match WRAP_* in mipmap.glsl.
    gl.uniform1i(uniforms.wrap, wrapMode === "repeat" ? 1 : wrapMode === "mirror" ? 2 : 0)
    gl.uniform1f(uniforms.alphaScale, 1.0)

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.bindTexture(gl.TEXTURE_2D, texture)

    let w = width
    let h = height
    for (let level = 1; level < mipmapCount; level++) {
      w = Math.max(1, Math.floor(w / 2))
      h = Math.max(1, Math.floor(h / 2))

      // Read the previous level as the base level, so that the level being written is not
      // part of what the shader samples.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, level - 1)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level)

      if (hasAlphaScale) {
        gl.uniform1f(uniforms.alphaScale, mipsAlphaScale[Math.min(level - 1, mipsAlphaScale.length - 1)])
      }

      gl.viewport(0, 0, w, h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    // Detach the texture, the framebuffer may be reused for something else.
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0)
  }

  // Copy level 0 of a texture into level 0 of another, flipping it vertically if requested.
  // The source must be color-renderable to be attached to a framebuffer (e.g. RGBA8).
  #blitTexture(src, dst, width, height, flipY) {
    const gl = this.#gl
    const readFbo = gl.createFramebuffer()
    const drawFbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo)
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src, 0)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo)
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0)
    gl.blitFramebuffer(0, 0, width, height, 0, flipY ? height : 0, width, flipY ? 0 : height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.deleteFramebuffer(readFbo)
    gl.deleteFramebuffer(drawFbo)
  }

  // Save the GL state that encodeTexture modifies (to avoid interfering with three.js or other
  // renderers), and set the state that it needs.
  // The enable flags are read with isEnabled: unlike getParameter, which in Chrome is a synchronous
  // round trip that waits for all the queued GPU work, isEnabled is answered from client side state.
  #saveState() {
    const gl = this.#gl
    const savedState = {
      program: gl.getParameter(gl.CURRENT_PROGRAM),
      activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE),
      textureBinding: gl.getParameter(gl.TEXTURE_BINDING_2D),
      framebuffer: gl.getParameter(gl.FRAMEBUFFER_BINDING),
      readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
      viewport: gl.getParameter(gl.VIEWPORT),
      blend: gl.isEnabled(gl.BLEND),
      depthTest: gl.isEnabled(gl.DEPTH_TEST),
      stencilTest: gl.isEnabled(gl.STENCIL_TEST),
      cullFace: gl.isEnabled(gl.CULL_FACE),
      scissorTest: gl.isEnabled(gl.SCISSOR_TEST),
      pixelPackBuffer: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING),
      pixelUnpackBuffer: gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING),
      textureBinding2DArray: gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY),
      textureBindingCube: gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP),
      unpackFlipY: gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL),
      unpackPremultiplyAlpha: gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL),
      arrayBuffer: gl.getParameter(gl.ARRAY_BUFFER_BINDING),
      vertexArray: gl.getParameter(gl.VERTEX_ARRAY_BINDING)
    }

    gl.activeTexture(gl.TEXTURE0)
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.SCISSOR_TEST)

    return savedState
  }

  #restoreState(savedState) {
    const gl = this.#gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, savedState.framebuffer)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, savedState.readFramebuffer)
    gl.activeTexture(savedState.activeTexture)
    gl.bindTexture(gl.TEXTURE_2D, savedState.textureBinding)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, savedState.textureBinding2DArray)
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, savedState.textureBindingCube)
    gl.useProgram(savedState.program)
    gl.viewport(savedState.viewport[0], savedState.viewport[1], savedState.viewport[2], savedState.viewport[3])
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, savedState.pixelPackBuffer)
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, savedState.pixelUnpackBuffer)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, savedState.unpackFlipY)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, savedState.unpackPremultiplyAlpha)

    // Restore enable/disable state
    if (savedState.blend) gl.enable(gl.BLEND)
    else gl.disable(gl.BLEND)
    if (savedState.depthTest) gl.enable(gl.DEPTH_TEST)
    else gl.disable(gl.DEPTH_TEST)
    if (savedState.stencilTest) gl.enable(gl.STENCIL_TEST)
    else gl.disable(gl.STENCIL_TEST)
    if (savedState.cullFace) gl.enable(gl.CULL_FACE)
    else gl.disable(gl.CULL_FACE)
    if (savedState.scissorTest) gl.enable(gl.SCISSOR_TEST)
    else gl.disable(gl.SCISSOR_TEST)

    // Restore array buffer and VAO binding
    gl.bindBuffer(gl.ARRAY_BUFFER, savedState.arrayBuffer)
    gl.bindVertexArray(savedState.vertexArray)
  }

  #glWrapMode(wrapMode) {
    const gl = this.#gl
    if (wrapMode === "repeat") return gl.REPEAT
    if (wrapMode === "mirror") return gl.MIRRORED_REPEAT
    return gl.CLAMP_TO_EDGE
  }

  // Filtering and wrapping of a new output texture, which has to be bound to TEXTURE_2D.
  #setSamplerState(mipmapCount, glWrapMode) {
    const gl = this.#gl
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapCount > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, glWrapMode)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, glWrapMode)
  }

  // Create or reuse the RGBA8 texture that holds the source image, and leave it bound. A cached
  // texture is only reused when it has exactly the same size as the image: the mipmap shader and
  // the encoders read the whole texture (edge blocks and mip filters fetch past the image extent),
  // so a larger texture would bleed the previous image into the result.
  // See https://github.com/Ludicon/spark.js/issues/42.
  #acquireSourceTexture(width, height, mipmapCount, glWrapMode, hdr = false) {
    const gl = this.#gl
    const reuse =
      this.#cacheTempResources &&
      this.#cachedSrcTexture &&
      this.#cachedSrcWidth === width &&
      this.#cachedSrcHeight === height &&
      this.#cachedSrcMipLevelCount >= mipmapCount &&
      this.#cachedSrcHdr === hdr

    let texture = this.#cachedSrcTexture
    if (reuse) {
      gl.bindTexture(gl.TEXTURE_2D, texture)
    } else {
      if (this.#cacheTempResources && this.#cachedSrcTexture) {
        gl.deleteTexture(this.#cachedSrcTexture)
      }
      // When caching, honor the mipmap allocation hint (minSize does not apply, see above).
      const allocMipLevelCount = Math.max(mipmapCount, this.#cacheAllocateMipmaps ? fullMipmapCount(width, height) : 1)
      texture = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texStorage2D(gl.TEXTURE_2D, allocMipLevelCount, hdr ? gl.RGBA16F : gl.RGBA8, width, height)
      if (this.#cacheTempResources) {
        this.#cachedSrcTexture = texture
        this.#cachedSrcWidth = width
        this.#cachedSrcHeight = height
        this.#cachedSrcMipLevelCount = allocMipLevelCount
        this.#cachedSrcHdr = hdr
      }
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, glWrapMode)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, glWrapMode)
    return texture
  }

  #resolveUncompressedChannelCount(options) {
    const formatOption = options.format ?? "rgb"
    const channels = resolveChannelCount(formatOption, SparkFormatMap)
    if (channels === undefined) {
      throw new Error(`Unsupported format: ${formatOption}`)
    }
    return channels
  }

  // encodeTexture without the codecs. Whenever possible the image is uploaded, and its mipmaps
  // generated, directly in the output texture. An RGBA8 intermediate texture is only needed for
  // WebGL texture inputs, for R8 and RG8 mipmaps (normal maps are renormalized using the third
  // channel), and for mipmaps written into a caller's texture. HDR textures are RGBA16F, and
  // RGB9_E5 is packed from an RGBA16F intermediate by a shader.
  async #encodeUncompressed(image, options, inputTexture, width, height) {
    const gl = this.#gl
    const channels = this.#resolveUncompressedChannelCount(options)
    const { internalFormat, transferFormat, type, sparkFormat, texelSize, hdr, packed, srgb } = uncompressedFormat(options, channels)
    const { mipmapCount, encodedMipmapCount } = resolveMipmapCount(options, width, height, 1)
    const generateMipmaps = encodedMipmapCount > 1

    // Anything but uploading an image renders into float textures.
    if (hdr && (inputTexture || generateMipmaps || packed) && !gl.getExtension("EXT_color_buffer_float")) {
      throw new Error("HDR textures require EXT_color_buffer_float")
    }

    const mipmapProgram = generateMipmaps ? await this.#loadMipmapProgram(hdr) : null
    const packProgram = packed ? await this.#loadPackProgram() : null

    // dispose() may have run while the mipmap program was loading.
    if (this.#disposed) {
      throw new Error("SparkGL was disposed while encoding")
    }

    const outputDesc = options.outputTexture
    const outputTarget = outputDesc?.target ?? "2d"
    if (outputDesc && outputTarget !== "2d" && outputTarget !== "2d-array" && outputTarget !== "cube") {
      throw new Error(`Unsupported outputTexture target: ${outputTarget}`)
    }
    const outputLayerCount = outputTarget === "cube" ? 6 : outputTarget === "2d-array" ? (outputDesc.layerCount ?? 1) : 1
    const outputIsLayered = outputTarget !== "2d"
    const layerSelected = options.outputMipLevel !== undefined || options.outputLayer !== undefined || options.outputOrigin !== undefined
    const { reuse, outputMipLevel, outputLayer, outputOriginX, outputOriginY } = resolveOutputTexture(
      options,
      outputDesc && (!outputIsLayered || layerSelected)
        ? {
            width: outputDesc.width,
            height: outputDesc.height,
            mipLevelCount: outputDesc.mipmapCount,
            layerCount: outputLayerCount,
            format: outputDesc.format
          }
        : null,
      { width, height, mipmapCount, encodedMipmapCount, format: internalFormat }
    )

    const savedState = this.#saveState()
    const wrapMode = options.wrap || "clamp"
    const glWrapMode = this.#glWrapMode(wrapMode)
    const flipY = Boolean(options.flipY)

    const texture = reuse ? outputDesc.texture : gl.createTexture()
    const target = reuse && outputIsLayered ? (outputTarget === "cube" ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D_ARRAY) : gl.TEXTURE_2D
    const faceTarget = target === gl.TEXTURE_CUBE_MAP ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + outputLayer : target
    gl.bindTexture(target, texture)
    if (!reuse) {
      gl.texStorage2D(gl.TEXTURE_2D, mipmapCount, internalFormat, width, height)
    }

    // Images are uploaded without premultiplying.
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY)

    // Type of the source image data. Packed textures receive it in the intermediate texture.
    const imageType = hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE
    if (!inputTexture && !generateMipmaps && !packed) {
      // Upload straight into the output.
      if (target === gl.TEXTURE_2D_ARRAY) {
        gl.texSubImage3D(target, outputMipLevel, outputOriginX, outputOriginY, outputLayer, width, height, 1, transferFormat, type, image)
      } else {
        gl.texSubImage2D(faceTarget, outputMipLevel, outputOriginX, outputOriginY, width, height, transferFormat, type, image)
      }
    } else {
      const workInOutput = !inputTexture && !reuse && channels >= 3 && !packed
      let workingTexture = texture
      if (!workInOutput) {
        workingTexture = this.#acquireSourceTexture(width, height, encodedMipmapCount, glWrapMode, hdr)
      }

      if (inputTexture) {
        this.#blitTexture(inputTexture.texture, workingTexture, width, height, flipY)
      } else {
        gl.bindTexture(gl.TEXTURE_2D, workingTexture)
        // The mipmap shader cannot render into the texture while a mipmap filter is selected.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, imageType, image)
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)

      const fbo = gl.createFramebuffer()
      if (generateMipmaps) {
        // The hardware decodes and encodes sRGB textures, the shader must not do it again.
        let colorMode = srgb && !workInOutput ? ColorMode.sRGB : ColorMode.Linear
        if (channels === 4) colorMode |= ColorMode.Alpha
        if (options.normal && !hdr) colorMode = ColorMode.Normal
        this.#generateMipmaps(
          mipmapProgram,
          fbo,
          workingTexture,
          width,
          height,
          encodedMipmapCount,
          colorMode,
          options.mipmapFilter,
          wrapMode,
          options.mipsAlphaScale,
          hdr
        )
        gl.bindTexture(gl.TEXTURE_2D, workingTexture)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0)
      }

      if (!workInOutput) {
        const output = { texture, target, faceTarget, outputMipLevel, outputLayer, outputOriginX, outputOriginY }
        if (packed) {
          this.#packLevels(packProgram, workingTexture, fbo, encodedMipmapCount, width, height, output)
        } else {
          this.#transferLevels(workingTexture, fbo, encodedMipmapCount, width, height, srgb, output)
        }
        if (!this.#cacheTempResources) gl.deleteTexture(workingTexture)
      }
      gl.deleteFramebuffer(fbo)
    }

    // Set last, see above. A reused texture belongs to the caller, its sampler state is left alone.
    if (!reuse) {
      gl.bindTexture(gl.TEXTURE_2D, texture)
      this.#setSamplerState(mipmapCount, glWrapMode)
    }

    this.#restoreState(savedState)

    let byteLength = 0
    for (let level = 0; level < encodedMipmapCount; level++) {
      byteLength += texelSize * Math.max(1, width >> level) * Math.max(1, height >> level)
    }
    const textureObject = {
      texture,
      width: reuse ? outputDesc.width : width,
      height: reuse ? outputDesc.height : height,
      format: internalFormat,
      sparkFormat,
      srgb,
      mipmapCount: reuse ? outputDesc.mipmapCount : mipmapCount,
      byteLength,
      destroy: () => gl.deleteTexture(texture)
    }
    if (reuse && outputIsLayered) {
      textureObject.target = outputTarget
      textureObject.layerCount = outputLayerCount
    }
    return textureObject
  }

  // Copy the mip levels of an RGBA8 texture into the output texture, converting the format.
  #transferLevels(source, fbo, mipmapCount, width, height, srgb, output) {
    const gl = this.#gl
    const { texture, target, faceTarget, outputMipLevel, outputLayer, outputOriginX: x, outputOriginY: y } = output
    const copy = srgb ? this.#loadSrgbCopyProgram() : null
    const drawFbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo)
    if (copy) {
      gl.useProgram(copy.program) // uSrc is left at its default, texture unit 0.
      gl.uniform2i(copy.offset, x, y)
      gl.bindTexture(gl.TEXTURE_2D, source)
    }

    for (let level = 0; level < mipmapCount; level++) {
      const w = Math.max(1, width >> level)
      const h = Math.max(1, height >> level)
      if (target === gl.TEXTURE_2D_ARRAY) {
        gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, outputMipLevel + level, outputLayer)
      } else {
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, faceTarget, texture, outputMipLevel + level)
      }
      if (copy) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, level)
        gl.viewport(x, y, w, h)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      } else {
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, source, level)
        gl.blitFramebuffer(0, 0, w, h, x, y, x + w, y + h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
      }
    }

    if (copy) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0)
    gl.deleteFramebuffer(drawFbo)
  }

  async encodeTexture(image, options = {}) {
    if (!this.#codecs) options = withoutCodecs(options)
    const gl = this.#gl

    // Decode raw byte sources (URLs, Blobs) and recurse so we can close the resulting image
    // (loadImage / loadImageFromBlob may return a VideoFrame on Firefox).
    if (typeof image === "string" || image instanceof Blob) {
      const loaded = image instanceof Blob ? await loadImageFromBlob(image) : await loadImage(image)
      try {
        return await this.encodeTexture(loaded, options)
      } finally {
        loaded.close?.()
      }
    }

    // UNPACK_FLIP_Y_WEBGL does not apply to ImageBitmap sources (their orientation is fixed when
    // they are created), so flip those with createImageBitmap and encode the flipped copy.
    if (image instanceof ImageBitmap && options.flipY) {
      const flipped = await createImageBitmap(image, { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" })
      try {
        return await this.encodeTexture(flipped, { ...options, flipY: false })
      } finally {
        flipped.close()
      }
    }

    // A caller's WebGL texture comes in a { texture, width, height } descriptor, since WebGL
    // cannot query the size of a texture.
    const inputTexture = image.texture instanceof WebGLTexture ? image : null

    // Diagnose image type
    this.#log(`Image type: ${inputTexture ? "WebGLTexture" : image.constructor.name}`)

    const width = image.displayWidth ?? image.width ?? image.videoWidth
    const height = image.displayHeight ?? image.height ?? image.videoHeight
    if (inputTexture && !(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) {
      throw new Error(`Input texture descriptor needs a positive integer width and height, got ${width}x${height}`)
    }
    assert(width && height)

    if (isUncompressedRequest(options)) {
      return this.#encodeUncompressed(image, options, inputTexture, width, height)
    }

    // Choose format. Default to "rgb" if no format specified
    const formatOption = options.format ?? "rgb"

    let format
    if (typeof formatOption === "string") {
      format = this.#getPreferredFormat(formatOption, options.preferLowQuality, !!options.hdr)
      if (format === undefined) {
        throw new Error(options.hdr || formatOption == "hdr" ? `Unsupported HDR format: ${formatOption}` : `Unsupported format: ${formatOption}`)
      }
    } else {
      // Numeric format directly specified
      format = formatOption
      if (!this.#supportedFormats.has(format)) {
        throw new Error(`Format not supported: ${SparkFormatName[format]}`)
      }
    }

    // Load and compile shader program
    const program = await this.#loadProgram(format)

    this.#log(`Selected format: ${SparkFormatName[format]}`)

    const blockSize = SparkBlockSize[format]
    // HDR formats use an RGBA16F source texture and mipmaps.
    const hdr = isFormatHDR(format)

    // Determine if we should use sRGB format
    const srgb = (options.srgb || options.format?.endsWith("srgb")) && SparkFormatIsRGB[format]
    const glFormatPair = SparkGLFormats[format]
    const glFormat = glFormatPair ? (srgb ? glFormatPair[1] : glFormatPair[0]) : null
    const glUintFormat = SparkGLUintFormats[format]

    this.#log(`Using ${srgb ? "sRGB" : "linear"} color space`)

    // How the mipmap filter interprets the colors.
    let colorMode = ColorMode.Linear
    if (srgb) colorMode = ColorMode.sRGB
    if (isFormatAlpha(format)) colorMode |= ColorMode.Alpha
    if (options.normal && !hdr) colorMode = ColorMode.Normal

    // Determine mipmap counts: mipmapCount is the number of levels of the output texture,
    // encodedMipmapCount the number of levels this call writes (see resolveMipmapCount).
    const { mipmapCount, encodedMipmapCount } = resolveMipmapCount(options, width, height)
    const generateMipmaps = encodedMipmapCount > 1

    // The mipmap program has to be loaded before the GL state is saved, see below.
    const mipmapProgram = generateMipmaps ? await this.#loadMipmapProgram(hdr) : null

    // Resolve the output texture before touching any GL state, so that a rejected
    // outputTexture leaves the context untouched. The caller passes a previous
    // encodeTexture() result object (or an equivalent description of its own texture).
    // Array and cube map textures are described by `target` (2D when omitted). A cube map has
    // 6 layers, one per face in the order +X, -X, +Y, -Y, +Z, -Z.
    const outputDesc = options.outputTexture
    const outputTarget = outputDesc?.target ?? "2d"
    if (outputDesc && outputTarget !== "2d" && outputTarget !== "2d-array" && outputTarget !== "cube") {
      throw new Error(`Unsupported outputTexture target: ${outputTarget}`)
    }
    const outputLayerCount = outputTarget === "cube" ? 6 : outputTarget === "2d-array" ? (outputDesc.layerCount ?? 1) : 1
    const outputIsLayered = outputTarget !== "2d"
    const layerSelected = options.outputMipLevel !== undefined || options.outputLayer !== undefined || options.outputOrigin !== undefined

    // Without outputMipLevel or outputLayer the texture is only a hint, and a layered texture
    // can never be reused as a plain 2D result.
    const {
      reuse: reuseOutput,
      outputMipLevel,
      outputLayer,
      outputOriginX,
      outputOriginY
    } = resolveOutputTexture(
      options,
      outputDesc && (!outputIsLayered || layerSelected)
        ? {
            width: outputDesc.width,
            height: outputDesc.height,
            mipLevelCount: outputDesc.mipmapCount,
            layerCount: outputLayerCount,
            format: outputDesc.format
          }
        : null,
      { width, height, mipmapCount, encodedMipmapCount, format: glFormat }
    )

    // Make sure we don't have any async code after this, otherwise timing will be incorrect
    // and state restoration will fail.
    const timingLabel = `encodeTexture #${++this.#encodeCounter}`
    this.#time(timingLabel)

    const savedState = this.#saveState()

    const wrapMode = options.wrap || "clamp"
    const glWrapMode = this.#glWrapMode(wrapMode)

    const cacheTempResources = this.#cacheTempResources

    // A caller's texture is encoded in place when nothing needs to be done to it: the encoders
    // fetch texels from level 0 (relative to TEXTURE_BASE_LEVEL, which is saved and restored),
    // so its sampler state does not matter. Otherwise its level 0 is copied into our own source
    // texture, flipped on the way if requested, and mipmaps are generated from the copy.
    const useInputDirectly = inputTexture && !options.flipY && !generateMipmaps
    let srcTexture
    let savedBaseLevel = 0

    if (useInputDirectly) {
      srcTexture = inputTexture.texture
      gl.bindTexture(gl.TEXTURE_2D, srcTexture)
      savedBaseLevel = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL)
    } else {
      srcTexture = this.#acquireSourceTexture(width, height, encodedMipmapCount, glWrapMode, hdr)

      if (inputTexture) {
        this.#blitTexture(inputTexture.texture, srcTexture, width, height, Boolean(options.flipY))
      } else {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, Boolean(options.flipY))
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, image)
      }
    }

    // @@ Not sure it's worth caching the FBO instead of recreating it. We have to bind the
    // dst texture to it and that may change depending on the format.
    // Create or reuse FBO.
    let fbo
    if (cacheTempResources && this.#cachedFbo) {
      fbo = this.#cachedFbo
    } else {
      fbo = gl.createFramebuffer()
      if (cacheTempResources) {
        this.#cachedFbo = fbo
      }
    }

    // Generate mipmaps if requested
    if (generateMipmaps) {
      this.#generateMipmaps(
        mipmapProgram,
        fbo,
        srcTexture,
        width,
        height,
        encodedMipmapCount,
        colorMode,
        options.mipmapFilter,
        wrapMode,
        options.mipsAlphaScale,
        hdr
      )
      this.#log(`Generated ${encodedMipmapCount} mipmap levels`)
    }

    // Create or reuse output compressed texture (see resolveOutputTexture above).
    const compressedTexture = reuseOutput ? outputDesc.texture : gl.createTexture()
    // The GL target the results are uploaded to. A new texture is always a plain 2D texture.
    const dstTarget = reuseOutput && outputIsLayered ? (outputTarget === "cube" ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D_ARRAY) : gl.TEXTURE_2D
    gl.bindTexture(dstTarget, compressedTexture)
    if (!reuseOutput) {
      gl.texStorage2D(gl.TEXTURE_2D, mipmapCount, glFormat, width, height)

      // A reused texture belongs to the caller, its sampler state is left alone.
      this.#setSamplerState(mipmapCount, glWrapMode)
    }

    const bw = Math.ceil(width / 4)
    const bh = Math.ceil(height / 4)
    const dstBufferSize = blockSize * bw * bh
    let byteLength = 0

    // Minimum allocation size for cached block resources.
    const minBlocks = Math.ceil(this.#cacheMinSize / 4)
    const minBw = Math.max(bw, minBlocks)
    const minBh = Math.max(bh, minBlocks)
    const allocBufferSize = blockSize * minBw * minBh

    // Create or reuse temporary buffer.
    let dstBuffer
    if (cacheTempResources && this.#cachedBuffer && this.#cachedBufferSize >= dstBufferSize) {
      dstBuffer = this.#cachedBuffer
    } else {
      if (cacheTempResources && this.#cachedBuffer) {
        gl.deleteBuffer(this.#cachedBuffer)
      }
      dstBuffer = gl.createBuffer()
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, dstBuffer)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, cacheTempResources ? allocBufferSize : dstBufferSize, gl.STREAM_COPY)
      if (cacheTempResources) {
        this.#cachedBuffer = dstBuffer
        this.#cachedBufferSize = allocBufferSize
      }
    }
    // We bind it to PIXEL_PACK_BUFFER to copy the render target into it.
    // We bind it to PIXEL_UNPACK_BUFFER to copy the contents to the compressed texture.
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, dstBuffer)
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, dstBuffer)

    // Create or reuse render target (uint) texture.
    // Need different textures for 8-byte and 16-byte per block formats.
    let mipDstTexture

    if (blockSize === 8) {
      const needsRealloc = !cacheTempResources || this.#cachedTexture8Width < bw || this.#cachedTexture8Height < bh

      if (cacheTempResources && this.#cachedTexture8 && !needsRealloc) {
        mipDstTexture = this.#cachedTexture8
      } else {
        if (cacheTempResources && this.#cachedTexture8) {
          gl.deleteTexture(this.#cachedTexture8)
        }
        mipDstTexture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, mipDstTexture)
        gl.texStorage2D(gl.TEXTURE_2D, 1, glUintFormat, minBw, minBh)
        if (cacheTempResources) {
          this.#cachedTexture8 = mipDstTexture
          this.#cachedTexture8Width = minBw
          this.#cachedTexture8Height = minBh
        }
      }
    } else {
      const needsRealloc = !cacheTempResources || this.#cachedTexture16Width < bw || this.#cachedTexture16Height < bh

      if (cacheTempResources && this.#cachedTexture16 && !needsRealloc) {
        mipDstTexture = this.#cachedTexture16
      } else {
        if (cacheTempResources && this.#cachedTexture16) {
          gl.deleteTexture(this.#cachedTexture16)
        }
        mipDstTexture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, mipDstTexture)
        gl.texStorage2D(gl.TEXTURE_2D, 1, glUintFormat, minBw, minBh)
        if (cacheTempResources) {
          this.#cachedTexture16 = mipDstTexture
          this.#cachedTexture16Width = minBw
          this.#cachedTexture16Height = minBh
        }
      }
    }

    // Bind the FBO and attach the render target texture.
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.readBuffer(gl.COLOR_ATTACHMENT0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mipDstTexture, 0)

    // Setup rendering state
    gl.useProgram(program)

    // Encode each mipmap level
    for (let mipLevel = 0; mipLevel < encodedMipmapCount; mipLevel++) {
      const mipWidth = Math.max(1, Math.floor(width >> mipLevel))
      const mipHeight = Math.max(1, Math.floor(height >> mipLevel))
      const mipBw = Math.ceil(mipWidth / 4)
      const mipBh = Math.ceil(mipHeight / 4)
      const mipSize = blockSize * mipBw * mipBh
      byteLength += mipSize

      // Bind input texture at current mip level
      gl.bindTexture(gl.TEXTURE_2D, srcTexture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, mipLevel)

      // Draw fullscreen triangle on the render target using the FBO
      gl.viewport(0, 0, mipBw, mipBh)
      gl.drawArrays(gl.TRIANGLES, 0, 3)

      // Copy dst texture to pixel buffer object
      gl.readPixels(0, 0, mipBw, mipBh, gl.RGBA_INTEGER, blockSize === 16 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 0)

      // Copy pixel buffer object to compressed texture at the current mip level
      gl.bindTexture(dstTarget, compressedTexture)
      if (dstTarget === gl.TEXTURE_2D_ARRAY) {
        gl.compressedTexSubImage3D(
          dstTarget,
          outputMipLevel + mipLevel,
          outputOriginX,
          outputOriginY,
          outputLayer,
          mipWidth,
          mipHeight,
          1,
          glFormat,
          mipSize,
          0
        )
      } else {
        // Cube map faces are addressed by target, in layer order.
        const faceTarget = dstTarget === gl.TEXTURE_CUBE_MAP ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + outputLayer : dstTarget
        gl.compressedTexSubImage2D(faceTarget, outputMipLevel + mipLevel, outputOriginX, outputOriginY, mipWidth, mipHeight, glFormat, mipSize, 0)
      }
    }

    // The encode loop leaves TEXTURE_BASE_LEVEL at the last mip level. Reset it so that a
    // reused source texture generates mipmaps from level 0 on the next encode, or restore the
    // caller's value on a texture encoded in place.
    gl.bindTexture(gl.TEXTURE_2D, srcTexture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, savedBaseLevel)

    // Cleanup temporary resources (unless cached)
    if (!cacheTempResources) {
      gl.deleteTexture(mipDstTexture)
      gl.deleteBuffer(dstBuffer)
      gl.deleteFramebuffer(fbo)
      if (!useInputDirectly) {
        gl.deleteTexture(srcTexture)
      }
    }

    this.#restoreState(savedState)

    this.#timeEnd(timingLabel)

    // Return the compressed texture. The result always describes the whole texture, which
    // may be larger than this encode when writing into a caller's texture; byteLength is
    // the number of bytes written by this call.
    const textureObject = {
      texture: compressedTexture,
      width: reuseOutput ? outputDesc.width : width,
      height: reuseOutput ? outputDesc.height : height,
      format: glFormat,
      sparkFormat: SparkFormatName[format],
      srgb,
      mipmapCount: reuseOutput ? outputDesc.mipmapCount : mipmapCount,
      byteLength,
      // WebGL textures are not freed until they are garbage collected, so this deletes it right away.
      destroy: () => gl.deleteTexture(compressedTexture)
    }
    if (reuseOutput && outputIsLayered) {
      textureObject.target = outputTarget
      textureObject.layerCount = outputLayerCount
    }

    return textureObject
  }
}

export default SparkGL
