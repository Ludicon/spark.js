// Reusing cached resources must not change the result of an encode. Each case is encoded once without
// caching, and then compared with the results of a single caching encoder that goes from every case to
// every other one.
import { Spark, SparkGL } from "../../src/index.js"
import { test, assert, skip, isSoftwareGL, makeNoiseImage, firstDifference } from "../harness.js"

// Half float encodings of 0.25, 0.5, 1, 2, 4 and 8.
const HALVES = [0x3400, 0x3800, 0x3c00, 0x4000, 0x4400, 0x4800]

const OPTIONS = [
  {},
  { mips: true },
  { flipY: true },
  { srgb: true, mips: true },
  { hdr: true },
  { hdr: true, mips: true },
  { hdr: true, flipY: true },
  { hdr: true, flipY: true, mips: true }
]

// Two sizes, and one of them is not a multiple of 4.
const makeImages = async () => [await makeNoiseImage(32, 16, 1), await makeNoiseImage(30, 18, 2)]

function makeCases(sources) {
  return sources.flatMap(({ name, source, hdrOnly }) =>
    OPTIONS.filter(o => !hdrOnly || o.hdr).map(options => ({
      label: `${name} ${JSON.stringify(options)}`,
      source,
      options: { format: "rgb", ...options }
    }))
  )
}

// A walk that visits every ordered pair of cases.
const allTransitions = cases => cases.flatMap(a => cases.flatMap(b => [a, b]))

function makeFloatTexture(device, width, height) {
  const texture = device.createTexture({
    size: [width, height],
    format: "rgba16float",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT
  })
  const data = new Uint16Array(width * height * 4)
  for (let i = 0, x = 3; i < data.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    data[i] = HALVES[(x >>> 24) % HALVES.length]
  }
  device.queue.writeTexture({ texture }, data, { bytesPerRow: width * 8 }, [width, height])
  return texture
}

// The compressed blocks of all the mip levels.
async function readBlocks(device, texture) {
  const blockSize = /^bc1|^bc4|^etc2|^eac-r11/.test(texture.format) ? 8 : 16
  const result = []
  for (let level = 0; level < texture.mipLevelCount; level++) {
    const bw = Math.ceil(Math.max(1, texture.width >> level) / 4)
    const bh = Math.ceil(Math.max(1, texture.height >> level) / 4)
    const bytesPerRow = Math.ceil((bw * blockSize) / 256) * 256
    const buffer = device.createBuffer({ size: bytesPerRow * bh, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const encoder = device.createCommandEncoder()
    encoder.copyTextureToBuffer({ texture, mipLevel: level }, { buffer, bytesPerRow }, [bw * 4, bh * 4])
    device.queue.submit([encoder.finish()])
    await buffer.mapAsync(GPUMapMode.READ)
    const mapped = new Uint8Array(buffer.getMappedRange())
    for (let y = 0; y < bh; y++) result.push(...mapped.subarray(y * bytesPerRow, y * bytesPerRow + bw * blockSize))
    buffer.destroy()
  }
  return new Uint8Array(result)
}

test("Spark: cached resources do not change the results of HDR and LDR encodes", async () => {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) skip("WebGPU not available")
  const device = await adapter.requestDevice({ requiredFeatures: Spark.getRequiredFeatures(adapter) })

  // Make the encoded textures readable.
  const createTexture = device.createTexture.bind(device)
  device.createTexture = desc => createTexture({ ...desc, usage: desc.usage | GPUTextureUsage.COPY_SRC })

  const uncached = await Spark.create(device, { attribution: false })
  const cached = await Spark.create(device, { attribution: false, cacheTempResources: true })
  if (!uncached.isFormatSupported("bc6h-rgb") && !uncached.isFormatSupported("astc-4x4-hdr-rgb")) skip("no HDR format")

  const [a, b] = await makeImages()
  const cases = makeCases([
    { name: "image 32x16", source: a },
    { name: "image 30x18", source: b },
    { name: "float texture", source: makeFloatTexture(device, 32, 16), hdrOnly: true }
  ])

  const encode = async (spark, { label, source, options }) => {
    device.pushErrorScope("validation")
    const texture = await spark.encodeTexture(source, options)
    const error = await device.popErrorScope()
    assert.ok(!error, `${label}: ${error?.message}`)
    const blocks = await readBlocks(device, texture)
    texture.destroy()
    return blocks
  }

  const expected = new Map()
  for (const c of cases) expected.set(c, await encode(uncached, c))

  let previous = "nothing"
  for (const c of allTransitions(cases)) {
    const difference = firstDifference(await encode(cached, c), expected.get(c))
    assert.ok(!difference, `${c.label} after ${previous}: ${difference}`)
    previous = c.label
  }

  uncached.dispose()
  cached.dispose()
  device.destroy()
})

test("SparkGL: cached resources do not change the results of HDR and LDR encodes", async () => {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  if (isSoftwareGL(gl)) skip("compressed mip levels are not reliable on software GL")
  if (!gl.getExtension("EXT_color_buffer_float")) skip("cannot read float textures")

  const uncached = SparkGL.create(gl, { attribution: false })
  const cached = SparkGL.create(gl, { attribution: false, cacheTempResources: true })
  if (!uncached.isFormatSupported("bc6h-rgb") && !uncached.isFormatSupported("astc-4x4-hdr-rgb")) skip("no HDR format")

  // WebGL requires the sizes of block compressed textures to be multiples of 4.
  const cases = makeCases([
    { name: "image 32x16", source: await makeNoiseImage(32, 16, 1) },
    { name: "image 64x32", source: await makeNoiseImage(64, 32, 2) }
  ])

  // Decode all the mip levels by rendering them into a float texture.
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, "void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }"],
    [
      gl.FRAGMENT_SHADER,
      "precision highp float; uniform highp sampler2D t; uniform int level; out vec4 color; void main() { color = texelFetch(t, ivec2(gl_FragCoord.xy), level); }"
    ]
  ]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, "#version 300 es\n" + source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)

  const decode = result => {
    const values = []
    for (let level = 0; level < result.mipmapCount; level++) {
      const width = Math.max(1, result.width >> level)
      const height = Math.max(1, result.height >> level)
      const target = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, target)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height)
      const fbo = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
      gl.useProgram(program)
      gl.bindTexture(gl.TEXTURE_2D, result.texture)
      gl.uniform1i(gl.getUniformLocation(program, "level"), level)
      gl.viewport(0, 0, width, height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const pixels = new Float32Array(width * height * 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels)
      values.push(...pixels)
      gl.deleteFramebuffer(fbo)
      gl.deleteTexture(target)
    }
    return new Uint8Array(new Float32Array(values).buffer)
  }

  const encode = async (spark, { label, source, options }) => {
    const result = await spark.encodeTexture(source, options)
    const values = decode(result)
    result.destroy()
    assert.equal(gl.getError(), gl.NO_ERROR, `${label}: GL error`)
    return values
  }

  const expected = new Map()
  for (const c of cases) expected.set(c, await encode(uncached, c))

  let previous = "nothing"
  for (const c of allTransitions(cases)) {
    const difference = firstDifference(await encode(cached, c), expected.get(c))
    assert.ok(!difference, `${c.label} after ${previous}: ${difference}`)
    previous = c.label
  }

  await uncached.dispose()
  await cached.dispose()
})
