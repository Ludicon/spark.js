// Tests of the compress: false path.
import { Spark, SparkGL, showAttribution } from "../../src/index.js"
import { test, assert, skip, boxNextLevel } from "../harness.js"
import { trackGL } from "../gl-tracker.js"

const W = 20
const H = 12 // Not multiples of 4 after the first level, and not powers of two.

const FORMATS = [
  { format: "r", channels: 1 },
  { format: "rg", channels: 2 },
  { format: "rgb", channels: 4 },
  { format: "rgba", channels: 4 },
  { format: "rgb", channels: 4, srgb: true }
]

// Noise, with a varying alpha.
const texels = new Uint8ClampedArray(W * H * 4)
for (let i = 0, x = 7; i < texels.length; i++) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0
  texels[i] = i % 4 === 3 ? 64 + ((x >>> 16) % 192) : x >>> 24
}
const makeImage = () => createImageBitmap(new ImageData(texels, W, H), { premultiplyAlpha: "none", colorSpaceConversion: "none" })

const toLinear = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
const toSrgb = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)

function level0(channels, flipY) {
  const result = []
  for (let y = 0; y < H; y++) {
    const row = (flipY ? H - 1 - y : y) * W
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < channels; c++) result.push(texels[(row + x) * 4 + c])
    }
  }
  return result
}

// The box filtered level 1, as computed by Spark: colors are linear, and weighted by alpha in rgba.
function level1({ format, channels, srgb }, flipY) {
  const source = level0(channels, flipY)
  const alphaWeighted = format === "rgba"
  const planes = []
  for (let c = 0; c < channels; c++) {
    const plane = new Float64Array(W * H)
    for (let i = 0; i < W * H; i++) {
      let v = source[i * channels + c] / 255
      if (srgb && c < 3) v = toLinear(v)
      if (alphaWeighted && c < 3) v *= source[i * channels + 3] / 255
      plane[i] = v
    }
    planes.push(boxNextLevel(plane, W, H))
  }
  const result = []
  for (let i = 0; i < planes[0].length; i++) {
    for (let c = 0; c < channels; c++) {
      let v = planes[c][i]
      if (alphaWeighted && c < 3) v /= planes[3][i]
      if (srgb && c < 3) v = toSrgb(v)
      result.push(v * 255)
    }
  }
  return result
}

function assertClose(actual, expected, tolerance, label) {
  assert.equal(actual.length, expected.length, `${label}: length ${actual.length} vs ${expected.length}`)
  for (let i = 0; i < actual.length; i++) {
    if (Math.abs(actual[i] - expected[i]) > tolerance) {
      throw new Error(`${label}: byte ${i} is ${actual[i]}, expected ${expected[i]}`)
    }
  }
}

async function createDevice() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) skip("WebGPU not available")
  return adapter.requestDevice({ requiredFeatures: Spark.getRequiredFeatures(adapter) })
}

async function readTexture(device, texture, channels, mipLevel = 0, layer = 0) {
  const width = Math.max(1, texture.width >> mipLevel)
  const height = Math.max(1, texture.height >> mipLevel)
  const bytesPerRow = Math.ceil((width * channels) / 256) * 256
  const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const encoder = device.createCommandEncoder()
  encoder.copyTextureToBuffer({ texture, mipLevel, origin: [0, 0, layer] }, { buffer, bytesPerRow }, [width, height])
  device.queue.submit([encoder.finish()])
  await buffer.mapAsync(GPUMapMode.READ)
  const mapped = new Uint8Array(buffer.getMappedRange())
  const result = []
  for (let y = 0; y < height; y++) result.push(...mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * channels))
  buffer.destroy()
  return result
}

const webgpuFormat = ({ channels, srgb }) => ["", "r8unorm", "rg8unorm", "", "rgba8unorm"][channels] + (srgb ? "-srgb" : "")

for (const cacheTempResources of [false, true]) {
  test(`Spark: uncompressed textures from images and textures (cache ${cacheTempResources})`, async () => {
    const device = await createDevice()
    const spark = await Spark.create(device, { cacheTempResources })
    device.pushErrorScope("validation")
    const image = await makeImage()
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT

    for (const source of ["image", "unorm texture", "srgb texture"]) {
      let input = image
      if (source !== "image") {
        input = device.createTexture({ size: [W, H], format: source === "srgb texture" ? "rgba8unorm-srgb" : "rgba8unorm", usage })
        device.queue.copyExternalImageToTexture({ source: image }, { texture: input }, [W, H])
      }

      for (const f of FORMATS) {
        for (const flipY of [false, true]) {
          for (const mips of [false, true]) {
            const label = `${source} ${f.format}${f.srgb ? " srgb" : ""} flipY=${flipY} mips=${mips}`
            const options = { compress: false, format: f.format, srgb: f.srgb, flipY, mips, mipmapFilter: "box" }
            const texture = await spark.encodeTexture(input, options)
            assert.equal(texture.format, webgpuFormat(f), label)
            assert.equal(texture.format, spark.resolveFormat(options).format, label)
            assert.equal(texture.width, W, label)
            assert.equal(texture.height, H, label)
            assert.equal(texture.mipLevelCount, mips ? 5 : 1, label)
            assert.ok(texture !== input, label)
            assertClose(await readTexture(device, texture, f.channels), level0(f.channels, flipY), 0, label)
            if (mips) assertClose(await readTexture(device, texture, f.channels, 1), level1(f, flipY), 1.5, `${label} level 1`)

            // Writing into a layer of a caller's array texture gives the same result.
            const array = device.createTexture({ size: [W, H, 3], format: texture.format, mipLevelCount: texture.mipLevelCount, usage })
            const result = await spark.encodeTexture(input, { ...options, outputTexture: array, outputLayer: 2 })
            assert.ok(result === array, label)
            for (let level = 0; level < texture.mipLevelCount; level++) {
              const expected = await readTexture(device, texture, f.channels, level)
              assertClose(await readTexture(device, array, f.channels, level, 2), expected, 0, `${label} layer level ${level}`)
            }
            texture.destroy()
            array.destroy()
          }
        }
      }
    }

    await device.queue.onSubmittedWorkDone()
    const error = await device.popErrorScope()
    assert.ok(!error, `WebGPU validation error: ${error?.message}`)
    spark.dispose()
    device.destroy()
  })
}

test("Spark: uncompressed atlas writes preserve the other texels", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device)
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT
  for (const f of FORMATS) {
    const atlas = device.createTexture({ size: [W * 2, H * 2], format: webgpuFormat(f), usage })
    const options = { compress: false, format: f.format, srgb: f.srgb, outputTexture: atlas }
    await spark.encodeTexture(await makeImage(), { ...options, outputOrigin: { x: 0, y: 0 } })
    await spark.encodeTexture(await makeImage(), { ...options, outputOrigin: { x: W, y: H } })
    const data = await readTexture(device, atlas, f.channels)
    const expected = new Array(data.length).fill(0)
    const tile = level0(f.channels, false)
    for (const [ox, oy] of [
      [0, 0],
      [W, H]
    ]) {
      for (let i = 0; i < tile.length; i++) {
        const x = (i % (W * f.channels)) + ox * f.channels
        const y = Math.floor(i / (W * f.channels)) + oy
        expected[y * W * 2 * f.channels + x] = tile[i]
      }
    }
    assertClose(data, expected, 0, f.format)
    atlas.destroy()
  }
  spark.dispose()
  device.destroy()
})

test("Spark: uncompressed encodes do not load any codec", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device)
  let modules = 0
  const createShaderModule = device.createShaderModule.bind(device)
  device.createShaderModule = desc => {
    modules++
    return createShaderModule(desc)
  }
  for (const format of ["r", "rg", "rgb", "rgba", "auto", "bc7", "astc"]) {
    const texture = await spark.encodeTexture(await makeImage(), { compress: false, format, mips: true })
    texture.destroy()
  }
  assert.equal(modules, 0, "a shader was compiled")
  spark.dispose()
  device.destroy()
})

// The cached input texture is shared between paths, and needs the usage of both.
test("Spark: cached input texture is reused by flipped, unflipped and uncompressed encodes", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device, { cacheTempResources: true })
  device.pushErrorScope("validation")
  const image = await makeImage()
  const square = await createImageBitmap(image, 0, 0, 12, 12)
  for (const options of [{ flipY: true }, {}, { compress: false, srgb: true, mips: true }, { mips: true }]) {
    const texture = await spark.encodeTexture(square, { format: "rgb", ...options })
    texture.destroy()
  }
  const error = await device.popErrorScope()
  assert.ok(!error, `WebGPU validation error: ${error?.message}`)
  spark.dispose()
  device.destroy()
})

function readGL(gl, result, channels, level = 0, layer) {
  const width = Math.max(1, result.width >> level)
  const height = Math.max(1, result.height >> level)
  const fbo = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  if (layer === undefined) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, result.texture, level)
  else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, result.texture, level, layer)
  const rgba = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
  gl.deleteFramebuffer(fbo)
  return Array.from(rgba).filter((_, i) => i % 4 < channels)
}

for (const cacheTempResources of [false, true]) {
  test(`SparkGL: uncompressed textures from images and textures (cache ${cacheTempResources})`, async () => {
    const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
    if (!gl) skip("WebGL2 not available")
    const spark = SparkGL.create(gl, { cacheTempResources })
    const image = await makeImage()
    const inputTexture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, inputTexture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image)

    for (const input of [image, { texture: inputTexture, width: W, height: H }]) {
      for (const f of FORMATS) {
        for (const flipY of [false, true]) {
          for (const mips of [false, true]) {
            const label = `${input === image ? "image" : "texture"} ${f.format}${f.srgb ? " srgb" : ""} flipY=${flipY} mips=${mips}`
            const options = { compress: false, format: f.format, srgb: f.srgb, flipY, mips, mipmapFilter: "box" }
            const result = await spark.encodeTexture(input, options)
            assert.equal(result.format, spark.resolveFormat(options).format, label)
            assert.equal(result.width, W, label)
            assert.equal(result.mipmapCount, mips ? 5 : 1, label)
            assertClose(readGL(gl, result, f.channels), level0(f.channels, flipY), 0, label)
            if (mips) assertClose(readGL(gl, result, f.channels, 1), level1(f, flipY), 1.5, `${label} level 1`)

            const array = {
              texture: gl.createTexture(),
              format: result.format,
              width: W,
              height: H,
              mipmapCount: result.mipmapCount,
              target: "2d-array",
              layerCount: 3
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, array.texture)
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, array.mipmapCount, array.format, W, H, 3)
            await spark.encodeTexture(input, { ...options, outputTexture: array, outputLayer: 2 })
            for (let level = 0; level < result.mipmapCount; level++) {
              assertClose(
                readGL(gl, array, f.channels, level, 2),
                readGL(gl, result, f.channels, level),
                f.srgb ? 1 : 0,
                `${label} layer level ${level}`
              )
            }
            assert.equal(gl.getError(), gl.NO_ERROR, label)
            result.destroy()
            gl.deleteTexture(array.texture)
          }
        }
      }
    }
    await spark.dispose()
  })
}

// Atlas writes with mips go through the intermediate texture, and have to land in their rectangle.
test("SparkGL: uncompressed encodes restore state, free resources and write mip levels", async () => {
  const canvas = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!canvas) skip("WebGL2 not available")
  const tracker = trackGL(canvas)
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  for (const f of FORMATS) {
    const options = { compress: false, format: f.format, srgb: f.srgb, mipmapFilter: "box" }
    const full = await spark.encodeTexture(await makeImage(), { ...options, mips: true })
    const output = { texture: gl.createTexture(), format: full.format, width: W * 2, height: H * 2, mipmapCount: 6 }
    gl.bindTexture(gl.TEXTURE_2D, output.texture)
    gl.texStorage2D(gl.TEXTURE_2D, 6, output.format, output.width, output.height)
    await spark.encodeTexture(await makeImage(), { ...options, mips: true, outputTexture: output, outputMipLevel: 1 })
    for (let level = 0; level < full.mipmapCount; level++) {
      // sRGB mips are filtered by the hardware in `full` and by the shader here, which may round differently.
      assertClose(readGL(gl, output, f.channels, level + 1), readGL(gl, full, f.channels, level), f.srgb ? 1 : 0, `${f.format} level ${level}`)
    }
    full.destroy()
    gl.deleteTexture(output.texture)
    assert.equal(gl.getError(), gl.NO_ERROR, f.format)
  }
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// HDR. The source values are exact half floats, most of them above 1.
const halfValue = (x, i) => {
  // Values whose mantissa rounds up when packed, the limits of the formats, and zero.
  const special = [0, 1023.5, 65024, 65504, 1, 0.5, 511.75, 2 ** -14]
  if (i < special.length) return special[i]
  const exponent = (x >>> 16) % 20
  return (1 + ((x >>> 6) & 1023) / 1024) * 2 ** (exponent - 8)
}
const hdrTexels = new Float32Array(W * H * 4)
for (let i = 0, x = 11; i < hdrTexels.length; i++) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0
  hdrTexels[i] = halfValue(x, i)
}

function toHalf(v) {
  const bits = new Uint32Array(new Float32Array([v]).buffer)[0]
  if (v === 0) return 0
  const exponent = (bits >>> 23) - 127 + 15
  // Only exact half floats are used.
  return exponent > 0 ? (exponent << 10) | ((bits >>> 13) & 1023) : Math.round(v * 2 ** 24)
}

// The reference encoder of EXT_texture_shared_exponent, and its decoder:
// https://registry.khronos.org/OpenGL/extensions/EXT/EXT_texture_shared_exponent.txt
function packRGB9E5(r, g, b) {
  const [rc, gc, bc] = [r, g, b].map(v => Math.min(Math.max(v, 0), 65408))
  const max = Math.max(rc, gc, bc)
  let e = Math.max(-16, max > 0 ? Math.floor(Math.log2(max)) : -16) + 16
  if (Math.floor(max / 2 ** (e - 24) + 0.5) === 512) e++
  const [qr, qg, qb] = [rc, gc, bc].map(v => Math.floor(v / 2 ** (e - 24) + 0.5))
  return (qr | (qg << 9) | (qb << 18) | (e << 27)) >>> 0
}
const unpackRGB9E5 = p => [p & 511, (p >>> 9) & 511, (p >>> 18) & 511].map(m => m * 2 ** ((p >>> 27) - 24))

const hdrSource = (channels, flipY) => {
  const result = []
  for (let y = 0; y < H; y++) {
    const row = (flipY ? H - 1 - y : y) * W
    for (let x = 0; x < W; x++) result.push(...hdrTexels.subarray((row + x) * 4, (row + x) * 4 + channels))
  }
  return result
}

function hdrLevel1(flipY) {
  const source = hdrSource(3, flipY)
  const planes = [0, 1, 2].map(c =>
    boxNextLevel(
      source.filter((_, i) => i % 3 === c),
      W,
      H
    )
  )
  return Array.from(planes[0]).flatMap((r, i) => [r, planes[1][i], planes[2][i]])
}

// Compare RGB values relative to the largest channel, which is what bounds the precision of rgb9e5.
function assertCloseHDR(actual, expected, tolerance, label) {
  assert.equal(actual.length, expected.length, `${label}: length ${actual.length} vs ${expected.length}`)
  for (let i = 0; i < actual.length; i += 3) {
    const limit = tolerance * Math.max(expected[i], expected[i + 1], expected[i + 2])
    for (let c = 0; c < 3; c++) {
      if (!(Math.abs(actual[i + c] - expected[i + c]) <= limit)) {
        throw new Error(`${label}: value ${i + c} is ${actual[i + c]}, expected ${expected[i + c]}`)
      }
    }
  }
}

const HDR_FORMATS = [
  { options: { hdr: true, format: "rgb" }, name: "rgba16float", channels: 3 },
  { options: { hdr: true, format: "rgba" }, name: "rgba16float", channels: 4 },
  { options: { format: "rgb9e5" }, name: "rgb9e5ufloat", channels: 3 },
  { options: { hdr: true, format: "rgb", preferLowQuality: true }, name: "rgb9e5ufloat", channels: 3 }
]

// RGB(A) values of a level, and the raw texels of rgb9e5.
async function readHDR(device, texture, channels, mipLevel = 0, layer = 0) {
  const packed = texture.format === "rgb9e5ufloat"
  const bytes = await readTexture(device, texture, packed ? 4 : 8, mipLevel, layer)
  const data = new Uint8Array(bytes).buffer
  if (packed) {
    const texels = Array.from(new Uint32Array(data))
    return { texels, values: texels.flatMap(unpackRGB9E5) }
  }
  const halves = new Uint16Array(data)
  const values = []
  for (let i = 0; i < halves.length; i++) {
    const e = (halves[i] >> 10) & 31
    const m = halves[i] & 1023
    if (i % 4 < channels) values.push(e ? (1 + m / 1024) * 2 ** (e - 15) : m * 2 ** -24)
  }
  return { values }
}

for (const cacheTempResources of [false, true]) {
  test(`Spark: uncompressed HDR textures (cache ${cacheTempResources})`, async () => {
    const device = await createDevice()
    const spark = await Spark.create(device, { cacheTempResources })
    device.pushErrorScope("validation")
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT
    const input = device.createTexture({ size: [W, H], format: "rgba16float", usage })
    device.queue.writeTexture({ texture: input }, new Uint16Array(Array.from(hdrTexels, toHalf)), { bytesPerRow: W * 8 }, [W, H])

    for (const { options: format, name, channels } of HDR_FORMATS) {
      for (const flipY of [false, true]) {
        for (const mips of [false, true]) {
          const label = `${JSON.stringify(format)} flipY=${flipY} mips=${mips}`
          const options = { compress: false, ...format, flipY, mips }
          const texture = await spark.encodeTexture(input, options)
          assert.equal(texture.format, name, label)
          assert.equal(spark.resolveFormat(options).format, name, label)
          assert.equal(texture.mipLevelCount, mips ? 5 : 1, label)

          const level0 = await readHDR(device, texture, channels)
          const source = hdrSource(channels, flipY)
          if (name === "rgb9e5ufloat") {
            const expected = []
            for (let i = 0; i < source.length; i += 3) expected.push(packRGB9E5(source[i], source[i + 1], source[i + 2]))
            assertClose(level0.texels, expected, 0, label)
          } else {
            assertClose(level0.values, source, 0, label)
          }
          if (mips && channels === 3) {
            const level1 = await readHDR(device, texture, channels, 1)
            assertCloseHDR(level1.values, hdrLevel1(flipY), 1 / 256, `${label} level 1`)
          }

          const array = device.createTexture({
            size: [W, H, 3],
            format: name,
            mipLevelCount: texture.mipLevelCount,
            usage: usage & ~(name === "rgb9e5ufloat" ? GPUTextureUsage.RENDER_ATTACHMENT : 0)
          })
          assert.ok((await spark.encodeTexture(input, { ...options, outputTexture: array, outputLayer: 2 })) === array, label)
          for (let level = 0; level < texture.mipLevelCount; level++) {
            const expected = await readHDR(device, texture, channels, level)
            assertClose((await readHDR(device, array, channels, level, 2)).values, expected.values, 0, `${label} layer level ${level}`)
          }
          texture.destroy()
          array.destroy()

          // 8-bit images are converted without changing the values.
          const fromImage = await spark.encodeTexture(await makeImage(), options)
          const bytes = level0Values(3, flipY)
          const actual = (await readHDR(device, fromImage, 3)).values.filter((_, i) => channels === 3 || i % 4 !== 3)
          if (channels === 3) assertCloseHDR(actual, bytes, 1 / 256, `${label} from image`)
          fromImage.destroy()
        }
      }
    }

    // sRGB sources are decoded, HDR textures are linear.
    const srgbInput = device.createTexture({ size: [W, H], format: "rgba8unorm-srgb", usage })
    device.queue.writeTexture({ texture: srgbInput }, texels, { bytesPerRow: W * 4 }, [W, H])
    const decoded = await spark.encodeTexture(srgbInput, { compress: false, hdr: true })
    // The hardware decoding of sRGB has limited precision near black.
    assertClose((await readHDR(device, decoded, 3)).values, level0Values(3, false).map(toLinear), 2 / 1024, "sRGB source")

    await assert.rejects(spark.encodeTexture(input, { compress: false, hdr: true, format: "rg" }), /Unsupported HDR format/)

    await device.queue.onSubmittedWorkDone()
    const error = await device.popErrorScope()
    assert.ok(!error, `WebGPU validation error: ${error?.message}`)
    spark.dispose()
    device.destroy()
  })
}

const level0Values = (channels, flipY) => level0(channels, flipY).map(v => v / 255)

// Sample all the texels of a level, since rgb9e5 textures cannot be attached to a framebuffer.
function makeSampler(gl) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, "void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }"],
    [
      gl.FRAGMENT_SHADER,
      "precision highp float; uniform highp sampler2DArray t; uniform ivec2 levelLayer; out vec4 color;" +
        "void main() { color = texelFetch(t, ivec3(gl_FragCoord.xy, levelLayer.y), levelLayer.x); }"
    ]
  ]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, "#version 300 es\n" + source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  const program2D = gl.createProgram()
  for (const shader of gl.getAttachedShaders(program)) {
    if (gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER) gl.attachShader(program2D, shader)
  }
  const fragment = gl.createShader(gl.FRAGMENT_SHADER)
  gl.shaderSource(
    fragment,
    "#version 300 es\nprecision highp float; uniform highp sampler2D t; uniform ivec2 levelLayer; out vec4 color;" +
      "void main() { color = texelFetch(t, ivec2(gl_FragCoord.xy), levelLayer.x); }"
  )
  gl.compileShader(fragment)
  gl.attachShader(program2D, fragment)
  gl.linkProgram(program2D)

  return (texture, channels, level, layer) => {
    const width = Math.max(1, W >> level)
    const height = Math.max(1, H >> level)
    const target = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, target)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height)
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
    const p = layer === undefined ? program2D : program
    gl.useProgram(p)
    gl.bindTexture(layer === undefined ? gl.TEXTURE_2D : gl.TEXTURE_2D_ARRAY, texture)
    gl.uniform2i(gl.getUniformLocation(p, "levelLayer"), level, layer ?? 0)
    gl.viewport(0, 0, width, height)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const pixels = new Float32Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels)
    gl.deleteFramebuffer(fbo)
    gl.deleteTexture(target)
    return Array.from(pixels).filter((_, i) => i % 4 < channels)
  }
}

for (const cacheTempResources of [false, true]) {
  test(`SparkGL: uncompressed HDR textures (cache ${cacheTempResources})`, async () => {
    const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
    if (!gl) skip("WebGL2 not available")
    if (!gl.getExtension("EXT_color_buffer_float")) skip("float textures are not renderable")
    const spark = SparkGL.create(gl, { cacheTempResources })
    const read = makeSampler(gl)
    const inputTexture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, inputTexture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, W, H)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, hdrTexels)
    const input = { texture: inputTexture, width: W, height: H }
    const image = await makeImage()

    for (const { options: format, name, channels } of HDR_FORMATS) {
      for (const flipY of [false, true]) {
        for (const mips of [false, true]) {
          for (const source of [input, image]) {
            const label = `${source === image ? "image" : "texture"} ${JSON.stringify(format)} flipY=${flipY} mips=${mips}`
            const options = { compress: false, ...format, flipY, mips }
            const result = await spark.encodeTexture(source, options)
            assert.equal(result.format, name === "rgb9e5ufloat" ? gl.RGB9_E5 : gl.RGBA16F, label)
            assert.equal(result.format, spark.resolveFormat(options).format, label)
            assert.equal(result.mipmapCount, mips ? 5 : 1, label)

            const level0 = read(result.texture, channels, 0)
            if (source === image) {
              if (channels === 3) assertCloseHDR(level0, level0Values(3, flipY), 1 / 256, label)
            } else if (name === "rgb9e5ufloat") {
              const values = hdrSource(3, flipY)
              const expected = []
              for (let i = 0; i < values.length; i += 3) expected.push(...unpackRGB9E5(packRGB9E5(values[i], values[i + 1], values[i + 2])))
              assertClose(level0, expected, 0, label)
            } else {
              assertClose(level0, hdrSource(channels, flipY), 0, label)
            }
            if (mips && source === input && channels === 3) {
              assertCloseHDR(read(result.texture, channels, 1), hdrLevel1(flipY), 1 / 256, `${label} level 1`)
            }

            const array = {
              texture: gl.createTexture(),
              format: result.format,
              width: W,
              height: H,
              mipmapCount: result.mipmapCount,
              target: "2d-array",
              layerCount: 3
            }
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, array.texture)
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, array.mipmapCount, array.format, W, H, 3)
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST)
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
            await spark.encodeTexture(source, { ...options, outputTexture: array, outputLayer: 2 })
            for (let level = 0; level < result.mipmapCount; level++) {
              assertClose(read(array.texture, channels, level, 2), read(result.texture, channels, level), 0, `${label} layer level ${level}`)
            }
            assert.equal(gl.getError(), gl.NO_ERROR, label)
            result.destroy()
            // Chrome may leave a deleted array texture bound, which is an error when spark.js restores the binding.
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
            gl.deleteTexture(array.texture)
          }
        }
      }
    }
    await spark.dispose()
  })
}

const badges = () => document.querySelectorAll('a[href="https://ludicon.com/sparkjs/"]').length

test("Spark: codecs: false only produces uncompressed textures, without attribution", async () => {
  showAttribution().remove() // Remove the ones of earlier tests.
  const device = await createDevice()
  const spark = await Spark.create(device, { codecs: false, preload: true })
  assert.equal(badges(), 0, "a badge was shown")
  assert.equal(spark.getSupportedFormats().length, 0)

  for (const [options, format] of [
    [{}, "rgba8unorm"],
    [{ format: "bc7-rgb" }, "rgba8unorm"],
    [{ format: "r", compress: false }, "r8unorm"],
    [{ hdr: true }, "rgba16float"],
    [{ format: "rgb9e5" }, "rgb9e5ufloat"]
  ]) {
    const label = JSON.stringify(options)
    const original = { ...options }
    const texture = await spark.encodeTexture(await makeImage(), options)
    assert.equal(texture.format, format, label)
    assert.equal(spark.resolveFormat(options).format, format, label)
    assert.equal(JSON.stringify(options), JSON.stringify(original), "the options were modified")
    texture.destroy()
  }

  const preferred = await spark.selectPreferredOptions(await makeImage())
  const texture = await spark.encodeTexture(await makeImage(), preferred)
  assert.ok(/8unorm/.test(texture.format), texture.format)
  texture.destroy()

  await assert.rejects(spark.encodeTexture(await makeImage(), { compress: true }), /codecs: false/)
  let thrown
  try {
    spark.resolveFormat({ compress: true })
  } catch (error) {
    thrown = error
  }
  assert.ok(/codecs: false/.test(thrown?.message), "resolveFormat accepted compress: true")
  spark.dispose()
  device.destroy()
})

test("SparkGL: codecs: false only produces uncompressed textures, without attribution", async () => {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  showAttribution().remove()
  const spark = SparkGL.create(gl, { codecs: false, preload: true })
  assert.equal(badges(), 0, "a badge was shown")
  assert.equal(spark.getSupportedFormats().length, 0)

  const result = await spark.encodeTexture(await makeImage(), { format: "rgb", mips: true })
  assert.equal(result.format, gl.RGBA8)
  assert.equal(spark.resolveFormat().format, gl.RGBA8)
  result.destroy()
  await assert.rejects(spark.encodeTexture(await makeImage(), { compress: true }), /codecs: false/)
  await spark.dispose()
})
