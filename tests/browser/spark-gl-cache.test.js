import { SparkGL } from "../../src/index.js"
import { test, assert, skip, isSoftwareGL, makeSolidImage, makeNoiseImage, firstDifference, makePixelImage, boxNextLevel } from "../harness.js"
import { trackGL } from "../gl-tracker.js"

function createGL() {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  if (isSoftwareGL(gl)) skip("compressed mip levels are not reliable on software GL")
  return trackGL(gl)
}

// Copy a w x h rectangle out of RGBA pixels that are `stride` texels wide.
function cropRGBA(pixels, stride, x, y, w, h) {
  const out = new Uint8Array(w * h * 4)
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * stride + x) * 4
    out.set(pixels.subarray(start, start + w * 4), row * w * 4)
  }
  return out
}

// Decode one mip level of a compressed texture back to RGBA8 by rendering it with texelFetch.
function readMipLevel(gl, texture, level, width, height) {
  const vs = `#version 300 es
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`
  const fs = `#version 300 es
    precision mediump float;
    uniform sampler2D uTexture;
    uniform int uLevel;
    out vec4 fragColor;
    void main() {
      fragColor = texelFetch(uTexture, ivec2(gl_FragCoord.xy), uLevel);
    }`
  const compile = (type, src) => {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    return shader
  }
  const vsShader = compile(gl.VERTEX_SHADER, vs)
  const fsShader = compile(gl.FRAGMENT_SHADER, fs)
  const program = gl.createProgram()
  gl.attachShader(program, vsShader)
  gl.attachShader(program, fsShader)
  gl.linkProgram(program)

  const target = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, target)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
  const fbo = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)

  gl.useProgram(program)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.uniform1i(gl.getUniformLocation(program, "uTexture"), 0)
  gl.uniform1i(gl.getUniformLocation(program, "uLevel"), level)
  gl.viewport(0, 0, width, height)
  gl.drawArrays(gl.TRIANGLES, 0, 3)

  const pixels = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)

  gl.deleteFramebuffer(fbo)
  gl.deleteTexture(target)
  gl.useProgram(null)
  gl.deleteProgram(program)
  gl.deleteShader(vsShader)
  gl.deleteShader(fsShader)
  return pixels
}

function assertSolid(pixels, [r, g, b], label, tolerance = 8) {
  for (let i = 0; i < pixels.length; i += 4) {
    const ok = Math.abs(pixels[i] - r) <= tolerance && Math.abs(pixels[i + 1] - g) <= tolerance && Math.abs(pixels[i + 2] - b) <= tolerance
    if (!ok) {
      throw new Error(`${label}: pixel ${i / 4} is (${pixels[i]}, ${pixels[i + 1]}, ${pixels[i + 2]}), expected (${r}, ${g}, ${b})`)
    }
  }
}

// Count createTexture calls: handle counting alone cannot see a delete+create reallocation.
function countTextureCreations(gl) {
  const counter = { count: 0 }
  const raw = gl.createTexture
  gl.createTexture = () => {
    counter.count++
    return raw.call(gl)
  }
  return counter
}

test("SparkGL: cached source texture is reused for an image of the same size", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: true })
  const format = "rgb"

  // First encode sizes the cache and leaves the source texture's base level dirty.
  const red = await spark.encodeTexture(await makeSolidImage(32, "#ff0000"), { format, generateMipmaps: true })
  assertSolid(readMipLevel(gl, red.texture, 0, 32, 32), [255, 0, 0], "red level 0")
  gl.deleteTexture(red.texture)

  const created = countTextureCreations(gl)
  const green = await spark.encodeTexture(await makeSolidImage(32, "#00ff00"), { format, generateMipmaps: true })
  assert.equal(created.count, 1, "expected only the output texture to be created")
  assert.equal(green.mipmapCount, 4, "unexpected mipmap count")
  for (let level = 0; level < 4; level++) {
    const size = 32 >> level
    assertSolid(readMipLevel(gl, green.texture, level, size, size), [0, 255, 0], `green level ${level}`)
  }
  gl.deleteTexture(green.texture)

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: cached source texture is reallocated for a smaller image", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: true })
  const format = "rgb"

  const red = await spark.encodeTexture(await makeSolidImage(32, "#ff0000"), { format, generateMipmaps: true })
  gl.deleteTexture(red.texture)

  // A larger cached texture must not be reused: its stale content would bleed into edge
  // blocks and mipmaps (https://github.com/Ludicon/spark.js/issues/42).
  const created = countTextureCreations(gl)
  const green = await spark.encodeTexture(await makeSolidImage(16, "#00ff00"), { format, generateMipmaps: true })
  assert.equal(created.count, 2, "expected the output texture and a reallocated source texture")
  for (let level = 0; level < 3; level++) {
    const size = 16 >> level
    assertSolid(readMipLevel(gl, green.texture, level, size, size), [0, 255, 0], `green level ${level}`)
  }
  gl.deleteTexture(green.texture)

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: cached source texture is reallocated for a larger image", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: true })
  const format = "rgb"

  // Generating mipmaps creates the mipmap program, so do it before counting.
  const small = await spark.encodeTexture(await makeSolidImage(16, "#ff0000"), { format, generateMipmaps: true })
  gl.deleteTexture(small.texture)
  const live = tracker.live.size

  const big = await spark.encodeTexture(await makeSolidImage(32, "#0000ff"), { format, generateMipmaps: true })
  // Realloc replaces the cached source texture; only the new output is added.
  assert.equal(tracker.live.size, live + 1, `resource count changed after realloc: ${tracker.describe()}`)
  assertSolid(readMipLevel(gl, big.texture, 0, 32, 32), [0, 0, 255], "blue level 0")
  assertSolid(readMipLevel(gl, big.texture, 3, 4, 4), [0, 0, 255], "blue level 3")
  gl.deleteTexture(big.texture)

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: minSize allocates once for a sequence of growing encodes", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: { minSize: 512 } })
  const format = "rgb"

  const first = await spark.encodeTexture(await makeSolidImage(64, "#ff0000"), { format })
  gl.deleteTexture(first.texture)

  const created = countTextureCreations(gl)
  let buffersCreated = 0
  const rawCreateBuffer = gl.createBuffer
  gl.createBuffer = () => {
    buffersCreated++
    return rawCreateBuffer.call(gl)
  }
  for (const size of [128, 256, 512]) {
    const result = await spark.encodeTexture(await makeSolidImage(size, "#00ff00"), { format })
    assertSolid(readMipLevel(gl, result.texture, 0, size, size), [0, 255, 0], `${size} level 0`)
    gl.deleteTexture(result.texture)
  }
  // Per encode: the output texture, the source texture (exact size, so reallocated for each
  // new size) and one texture from readMipLevel. The block render target must not be
  // reallocated, nor the readback buffer.
  assert.equal(created.count, 9, `block render target was reallocated: ${created.count} textures created`)
  assert.equal(buffersCreated, 0, `readback buffer was reallocated: ${buffersCreated} buffers created`)

  // Larger than minSize still grows the cache.
  const big = await spark.encodeTexture(await makeSolidImage(1024, "#0000ff"), { format })
  assertSolid(readMipLevel(gl, big.texture, 0, 1024, 1024), [0, 0, 255], "1024 level 0")
  gl.deleteTexture(big.texture)

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: allocateMipmaps avoids reallocation when mipmaps are requested later", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: { minSize: 64, allocateMipmaps: true } })
  const format = "rgb"

  const flat = await spark.encodeTexture(await makeSolidImage(64, "#ff0000"), { format })
  gl.deleteTexture(flat.texture)

  const created = countTextureCreations(gl)
  const mipped = await spark.encodeTexture(await makeSolidImage(64, "#00ff00"), { format, generateMipmaps: true })
  assert.equal(created.count, 1, "expected only the output texture to be created")
  assertSolid(readMipLevel(gl, mipped.texture, 2, 16, 16), [0, 255, 0], "green level 2")
  gl.deleteTexture(mipped.texture)

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: without allocateMipmaps the source texture is reallocated once for mipmaps", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: { minSize: 64 } })
  const format = "rgb"

  const flat = await spark.encodeTexture(await makeSolidImage(64, "#ff0000"), { format })
  gl.deleteTexture(flat.texture)

  const created = countTextureCreations(gl)
  const mipped = await spark.encodeTexture(await makeSolidImage(64, "#00ff00"), { format, generateMipmaps: true })
  assert.equal(created.count, 2, "expected output texture plus one source reallocation")
  gl.deleteTexture(mipped.texture)

  // The reallocated source texture has a mip chain, so another mipmapped 64x64 reuses it.
  const again = await spark.encodeTexture(await makeSolidImage(64, "#0000ff"), { format, generateMipmaps: true })
  assert.equal(created.count, 3, "expected no further reallocation")
  assertSolid(readMipLevel(gl, again.texture, 3, 8, 8), [0, 0, 255], "blue level 3")
  gl.deleteTexture(again.texture)

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: invalid minSize is rejected", async () => {
  const tracker = createGL()
  let threw = false
  try {
    SparkGL.create(tracker.gl, { cacheTempResources: { minSize: -1 } })
  } catch {
    threw = true
  }
  assert.ok(threw, "expected an error for negative minSize")
})

const CONSISTENCY_SHAPES = [
  [1024, 256],
  [128, 64]
]

// Encode each shape with mipmaps and decode every level.
async function encodeAndDecodeAll(gl, spark, images) {
  const results = []
  for (const image of images) {
    const result = await spark.encodeTexture(image, { format: "rgb", generateMipmaps: true })
    const levels = []
    for (let level = 0; level < result.mipmapCount; level++) {
      const w = Math.max(1, image.width >> level)
      const h = Math.max(1, image.height >> level)
      levels.push(readMipLevel(gl, result.texture, level, w, h))
    }
    gl.deleteTexture(result.texture)
    results.push(levels)
  }
  return results
}

test("SparkGL: cacheTempResources does not change the encoded result", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const images = await Promise.all(CONSISTENCY_SHAPES.map(([w, h], i) => makeNoiseImage(w, h, i + 1)))

  const plain = SparkGL.create(gl)
  const expected = await encodeAndDecodeAll(gl, plain, images)
  await plain.dispose()

  // Size the cache with a large, contrasting encode first, then encode the test shapes.
  const cached = SparkGL.create(gl, { cacheTempResources: true })
  const big = await cached.encodeTexture(await makeSolidImage(1024, "#ff00ff"), { format: "rgb", generateMipmaps: true })
  gl.deleteTexture(big.texture)
  const actual = await encodeAndDecodeAll(gl, cached, images)
  await cached.dispose()

  for (let i = 0; i < images.length; i++) {
    assert.equal(actual[i].length, expected[i].length, `mip count differs for ${images[i].width}x${images[i].height}`)
    for (let level = 0; level < expected[i].length; level++) {
      const diff = firstDifference(actual[i][level], expected[i][level])
      assert.ok(!diff, `${images[i].width}x${images[i].height} level ${level}: ${diff}`)
    }
  }
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// Decode all `count` levels of a texture starting at `level`, given the size of that level.
function readLevels(gl, texture, level, width, height, count) {
  const levels = []
  for (let i = 0; i < count; i++) {
    levels.push(readMipLevel(gl, texture, level + i, Math.max(1, width >> i), Math.max(1, height >> i)))
  }
  return levels
}

test("SparkGL: outputMipLevel fills one mip chain across several encodes", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const base = await makeNoiseImage(256, 128, 1)
  const preview = await makeNoiseImage(64, 32, 2)
  const full = await makeNoiseImage(256, 128, 3)

  // References: each image encoded on its own.
  const baseRef = await spark.encodeTexture(base, { ...options, mips: true })
  const previewRef = await spark.encodeTexture(preview, { ...options, mips: true })
  const fullRef = await spark.encodeTexture(full, options)
  assert.equal(baseRef.mipmapCount, 2 + previewRef.mipmapCount)

  // The chain to fill, initially holding `base` at every level.
  const chain = await spark.encodeTexture(base, { ...options, mips: true })

  // Pass 1: the preview and its mipmaps go to levels 2 and below.
  const pass1 = await spark.encodeTexture(preview, { ...options, mips: true, outputTexture: chain, outputMipLevel: 2 })
  assert.equal(pass1.texture, chain.texture, "pass 1 did not write into the output texture")
  assert.equal(pass1.width, chain.width, "result should describe the output texture")
  assert.equal(pass1.mipmapCount, chain.mipmapCount, "result should describe the output texture")
  assert.equal(pass1.byteLength, previewRef.byteLength, "byteLength should be the bytes written")

  // Pass 2: the full image, without mipmaps, goes to level 0 only.
  const pass2 = await spark.encodeTexture(full, { ...options, outputTexture: chain, outputMipLevel: 0 })
  assert.equal(pass2.texture, chain.texture, "pass 2 did not write into the output texture")
  assert.equal(pass2.byteLength, fullRef.byteLength, "byteLength should be the bytes written")

  // Level 0 comes from pass 2, level 1 is untouched, levels 2.. come from pass 1.
  const actual = readLevels(gl, chain.texture, 0, 256, 128, chain.mipmapCount)
  const expected = [
    readLevels(gl, fullRef.texture, 0, 256, 128, 1)[0],
    readLevels(gl, baseRef.texture, 1, 128, 64, 1)[0],
    ...readLevels(gl, previewRef.texture, 0, 64, 32, previewRef.mipmapCount)
  ]
  for (let level = 0; level < expected.length; level++) {
    const diff = firstDifference(actual[level], expected[level])
    assert.ok(!diff, `level ${level}: ${diff}`)
  }

  for (const result of [baseRef, previewRef, fullRef, chain]) gl.deleteTexture(result.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: outputMipLevel validates the output texture", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const image = await makeNoiseImage(64, 32, 1)
  const single = await spark.encodeTexture(image, options) // 64x32, one level

  // Level 1 of `single` is 32x16, not 64x32.
  await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: single, outputMipLevel: 1 }), /does not fit/)
  // No room for the mip chain below level 0.
  await assert.rejects(spark.encodeTexture(image, { ...options, mips: true, outputTexture: single, outputMipLevel: 0 }), /does not fit/)
  await assert.rejects(spark.encodeTexture(image, { ...options, outputMipLevel: 0 }), /requires an outputTexture/)
  await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: single, outputMipLevel: -1 }), /non-negative integer/)

  // Without outputMipLevel a mismatch is not an error: a fresh texture is returned.
  const fresh = await spark.encodeTexture(image, { ...options, mips: true, outputTexture: single })
  assert.ok(fresh.texture !== single.texture, "a mismatched hint should allocate a fresh texture")
  // And an exact match is reused.
  const reused = await spark.encodeTexture(image, { ...options, outputTexture: single })
  assert.equal(reused.texture, single.texture, "a matching hint should be reused")

  gl.deleteTexture(single.texture)
  gl.deleteTexture(fresh.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: sampler state of a reused output texture is preserved", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const image = await makeNoiseImage(64, 32, 1)
  const result = await spark.encodeTexture(image, { format: "rgb", mips: true })

  gl.bindTexture(gl.TEXTURE_2D, result.texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 2)
  gl.bindTexture(gl.TEXTURE_2D, null)

  await spark.encodeTexture(image, { format: "rgb", mips: true, outputTexture: result })
  await spark.encodeTexture(await makeNoiseImage(32, 16, 2), { format: "rgb", outputTexture: result, outputMipLevel: 1 })

  gl.bindTexture(gl.TEXTURE_2D, result.texture)
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER), gl.NEAREST, "TEXTURE_MIN_FILTER was changed")
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S), gl.CLAMP_TO_EDGE, "TEXTURE_WRAP_S was changed")
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL), 2, "TEXTURE_BASE_LEVEL was changed")
  gl.bindTexture(gl.TEXTURE_2D, null)

  gl.deleteTexture(result.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: mipmapCount limits the generated chain", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const image = await makeNoiseImage(64, 32, 1)
  const options = { format: "rgb", mips: true }

  const full = await spark.encodeTexture(image, options)
  assert.equal(full.mipmapCount, 5, "default chain should stop at 4x4")
  const partial = await spark.encodeTexture(image, { ...options, mipmapCount: 3 })
  assert.equal(partial.mipmapCount, 3)
  const tiny = await spark.encodeTexture(image, { ...options, mipmapCount: 99 })
  assert.equal(tiny.mipmapCount, 7, "explicit count should be clamped to the chain down to 1x1")

  const expected = readLevels(gl, full.texture, 0, 64, 32, 3)
  const actual = readLevels(gl, partial.texture, 0, 64, 32, 3)
  for (let level = 0; level < 3; level++) {
    const diff = firstDifference(actual[level], expected[level])
    assert.ok(!diff, `level ${level}: ${diff}`)
  }
  // The levels shared with the default chain match, and the 1x1 level is the mean colour.
  const tinyLevels = readLevels(gl, tiny.texture, 0, 64, 32, 7)
  const fullLevels = readLevels(gl, full.texture, 0, 64, 32, 5)
  for (let level = 0; level < 5; level++) {
    const diff = firstDifference(tinyLevels[level], fullLevels[level])
    assert.ok(!diff, `level ${level}: ${diff}`)
  }
  assert.equal(tinyLevels[6].length, 4)

  await assert.rejects(spark.encodeTexture(image, { ...options, mipmapCount: 0 }), /positive integer/)
  await assert.rejects(spark.encodeTexture(image, { ...options, mipmapCount: 1.5 }), /positive integer/)

  for (const result of [full, partial, tiny]) gl.deleteTexture(result.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: a caller-supplied mip chain is encoded one level per call", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const levelCount = 4
  const images = []
  for (let level = 0; level < levelCount; level++) {
    images.push(await makeNoiseImage(64 >> level, 32 >> level, level + 1))
  }

  // First call allocates the chain and encodes level 0 only; the rest come one level per call.
  const chain = await spark.encodeTexture(images[0], { ...options, mipmapCount: levelCount })
  assert.equal(chain.mipmapCount, levelCount)
  const level0 = await spark.encodeTexture(images[0], options)
  assert.equal(chain.byteLength, level0.byteLength, "only level 0 should have been written")
  gl.deleteTexture(level0.texture)
  for (let level = 1; level < levelCount; level++) {
    const result = await spark.encodeTexture(images[level], { ...options, outputTexture: chain, outputMipLevel: level })
    assert.equal(result.texture, chain.texture)
  }

  // Every level matches the image encoded on its own.
  for (let level = 0; level < levelCount; level++) {
    const single = await spark.encodeTexture(images[level], options)
    const diff = firstDifference(
      readMipLevel(gl, chain.texture, level, 64 >> level, 32 >> level),
      readMipLevel(gl, single.texture, 0, 64 >> level, 32 >> level)
    )
    assert.ok(!diff, `level ${level}: ${diff}`)
    gl.deleteTexture(single.texture)
  }

  gl.deleteTexture(chain.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// Upload an image to an RGBA8 texture and describe it as an encodeTexture source.
function uploadTexture(gl, image) {
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, image.width, image.height)
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, image.width, image.height, gl.RGBA, gl.UNSIGNED_BYTE, image)
  gl.bindTexture(gl.TEXTURE_2D, null)
  return { texture, width: image.width, height: image.height }
}

for (const options of [{}, { flipY: true }, { mips: true }, { mips: true, flipY: true }]) {
  test(`SparkGL: a WebGL texture source encodes like the image (${JSON.stringify(options)})`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl)
    const image = await makeNoiseImage(64, 32, 1)
    const input = uploadTexture(gl, image)

    const expected = await spark.encodeTexture(image, { format: "rgb", ...options })
    const actual = await spark.encodeTexture(input, { format: "rgb", ...options })
    assert.equal(actual.mipmapCount, expected.mipmapCount)
    for (let level = 0; level < expected.mipmapCount; level++) {
      const w = Math.max(1, 64 >> level)
      const h = Math.max(1, 32 >> level)
      const diff = firstDifference(readMipLevel(gl, actual.texture, level, w, h), readMipLevel(gl, expected.texture, level, w, h))
      assert.ok(!diff, `level ${level}: ${diff}`)
    }

    gl.deleteTexture(expected.texture)
    gl.deleteTexture(actual.texture)
    gl.deleteTexture(input.texture)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}

test("SparkGL: a WebGL texture source encoded in place keeps its state and is not deleted", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: true })
  const image = await makeNoiseImage(64, 32, 1)
  const input = uploadTexture(gl, image)

  gl.bindTexture(gl.TEXTURE_2D, input.texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT)
  gl.bindTexture(gl.TEXTURE_2D, null)

  // Encoding in place allocates no source copy: only the output texture, render target and
  // readback are created.
  const creations = countTextureCreations(gl)
  const first = await spark.encodeTexture(input, { format: "rgb" })
  assert.equal(creations.count, 2, "in-place encode should allocate only the output and the render target")

  gl.bindTexture(gl.TEXTURE_2D, input.texture)
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER), gl.LINEAR, "TEXTURE_MIN_FILTER was changed")
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S), gl.MIRRORED_REPEAT, "TEXTURE_WRAP_S was changed")
  assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL), 0, "TEXTURE_BASE_LEVEL was changed")
  gl.bindTexture(gl.TEXTURE_2D, null)

  // The input texture is still usable afterwards (it was not deleted by the cleanup).
  const second = await spark.encodeTexture(input, { format: "rgb", outputTexture: first })
  assert.equal(second.texture, first.texture)
  assert.ok(gl.isTexture(input.texture), "input texture was deleted")

  await assert.rejects(spark.encodeTexture({ texture: input.texture, width: 0, height: 32 }, { format: "rgb" }), /positive integer/)

  gl.deleteTexture(first.texture)
  gl.deleteTexture(input.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: flipY flips every source type", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const bitmap = await makeNoiseImage(64, 32, 1)

  // Reference: the image flipped on the CPU, encoded without flipY.
  const flippedCanvas = new OffscreenCanvas(64, 32)
  const ctx = flippedCanvas.getContext("2d")
  ctx.translate(0, 32)
  ctx.scale(1, -1)
  ctx.drawImage(bitmap, 0, 0)
  const expected = await spark.encodeTexture(flippedCanvas, { format: "rgb" })
  const expectedPixels = readMipLevel(gl, expected.texture, 0, 64, 32)

  const canvas = new OffscreenCanvas(64, 32)
  canvas.getContext("2d").drawImage(bitmap, 0, 0)
  const sources = {
    ImageBitmap: bitmap,
    OffscreenCanvas: canvas,
    VideoFrame: new VideoFrame(canvas, { timestamp: 0 }),
    WebGLTexture: uploadTexture(gl, bitmap)
  }
  for (const [name, source] of Object.entries(sources)) {
    const result = await spark.encodeTexture(source, { format: "rgb", flipY: true })
    const diff = firstDifference(readMipLevel(gl, result.texture, 0, 64, 32), expectedPixels)
    assert.ok(!diff, `${name}: ${diff}`)
    gl.deleteTexture(result.texture)
  }
  sources.VideoFrame.close()

  gl.deleteTexture(expected.texture)
  gl.deleteTexture(sources.WebGLTexture.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// Decode one mip level of one layer of a compressed array or cube map texture back to RGBA8.
// `kind` is "array" or "cube".
function readLayer(gl, texture, kind, layer, level, width, height) {
  const glTarget = kind === "cube" ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D_ARRAY
  // Cube faces are sampled at texel centers with the standard face orientation.
  const faceDirections = ["vec3(1.0, -v, -u)", "vec3(-1.0, -v, u)", "vec3(u, 1.0, v)", "vec3(u, -1.0, -v)", "vec3(u, -v, 1.0)", "vec3(-u, -v, -1.0)"]
  const fetch =
    kind === "cube"
      ? `vec2 st = (gl_FragCoord.xy) / vec2(float(uSize.x), float(uSize.y));
         float u = st.x * 2.0 - 1.0;
         float v = st.y * 2.0 - 1.0;
         vec3 dir = ${faceDirections[layer]};
         fragColor = textureLod(uTexture, dir, float(uLevel));`
      : `fragColor = texelFetch(uTexture, ivec3(ivec2(gl_FragCoord.xy), ${layer}), uLevel);`
  const vs = `#version 300 es
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`
  const fs = `#version 300 es
    precision highp float;
    uniform highp ${kind === "cube" ? "samplerCube" : "sampler2DArray"} uTexture;
    uniform int uLevel;
    uniform ivec2 uSize;
    out vec4 fragColor;
    void main() {
      ${fetch}
    }`
  const compile = (type, src) => {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
    return shader
  }
  const vsShader = compile(gl.VERTEX_SHADER, vs)
  const fsShader = compile(gl.FRAGMENT_SHADER, fs)
  const program = gl.createProgram()
  gl.attachShader(program, vsShader)
  gl.attachShader(program, fsShader)
  gl.linkProgram(program)

  const target = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, target)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
  const fbo = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)

  gl.useProgram(program)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(glTarget, texture)
  if (kind === "cube") {
    gl.texParameteri(glTarget, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST)
    gl.texParameteri(glTarget, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  }
  gl.uniform1i(gl.getUniformLocation(program, "uTexture"), 0)
  gl.uniform1i(gl.getUniformLocation(program, "uLevel"), level)
  gl.uniform2i(gl.getUniformLocation(program, "uSize"), width, height)
  gl.viewport(0, 0, width, height)
  gl.drawArrays(gl.TRIANGLES, 0, 3)

  const pixels = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)

  gl.deleteFramebuffer(fbo)
  gl.deleteTexture(target)
  gl.bindTexture(glTarget, null)
  gl.useProgram(null)
  gl.deleteProgram(program)
  gl.deleteShader(vsShader)
  gl.deleteShader(fsShader)
  return pixels
}

// Texture arrays and cube maps are filled one layer (or face) per encode.
for (const [kind, layerCount] of [
  ["array", 3],
  ["cube", 6]
]) {
  test(`SparkGL: outputLayer fills the layers of a ${kind === "cube" ? "cube map" : "texture array"}`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl)
    const options = { format: "rgb", mips: true }
    const images = await Promise.all(Array.from({ length: layerCount }, (_, i) => makeNoiseImage(64, 64, i + 1)))

    const refs = []
    for (const image of images) refs.push(await spark.encodeTexture(image, options))

    // Allocate the destination texture the way a caller would.
    const glTarget = kind === "cube" ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D_ARRAY
    const texture = gl.createTexture()
    gl.bindTexture(glTarget, texture)
    if (kind === "cube") gl.texStorage2D(glTarget, refs[0].mipmapCount, refs[0].format, 64, 64)
    else gl.texStorage3D(glTarget, refs[0].mipmapCount, refs[0].format, 64, 64, layerCount)
    gl.bindTexture(glTarget, null)

    const output = {
      texture,
      width: 64,
      height: 64,
      mipmapCount: refs[0].mipmapCount,
      format: refs[0].format,
      target: kind === "cube" ? "cube" : "2d-array",
      layerCount
    }

    // Fill the layers in reverse order.
    for (let layer = layerCount - 1; layer >= 0; layer--) {
      const result = await spark.encodeTexture(images[layer], { ...options, outputTexture: output, outputLayer: layer })
      assert.equal(result.texture, texture, `layer ${layer} did not write into the output texture`)
      assert.equal(result.layerCount, layerCount, "result should describe the output texture")
      assert.equal(result.target, output.target, "result should describe the output texture")
    }

    for (let layer = 0; layer < layerCount; layer++) {
      for (let level = 0; level < output.mipmapCount; level++) {
        const size = Math.max(1, 64 >> level)
        const actual = readLayer(gl, texture, kind, layer, level, size, size)
        const expected = readMipLevel(gl, refs[layer].texture, level, size, size)
        const diff = firstDifference(actual, expected)
        assert.ok(!diff, `layer ${layer} level ${level}: ${diff}`)
      }
    }

    for (const ref of refs) gl.deleteTexture(ref.texture)
    gl.deleteTexture(texture)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}

test("SparkGL: outputLayer validates the output texture and preserves GL state", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const image = await makeNoiseImage(64, 64, 1)
  const single = await spark.encodeTexture(image, options)

  const array = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, array)
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, single.format, 64, 64, 3)
  const arrayDesc = { texture: array, width: 64, height: 64, mipmapCount: 1, format: single.format, target: "2d-array", layerCount: 3 }
  const cube = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube)
  gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, single.format, 64, 64)
  const cubeDesc = { texture: cube, width: 64, height: 64, mipmapCount: 1, format: single.format, target: "cube" }

  await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: arrayDesc, outputLayer: 3 }), /does not fit/)
  await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: cubeDesc, outputLayer: 6 }), /does not fit/)
  await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: single, outputLayer: 1 }), /does not fit/)
  await assert.rejects(spark.encodeTexture(image, { ...options, outputLayer: 0 }), /requires an outputTexture/)
  await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: arrayDesc, outputLayer: -1 }), /non-negative integer/)
  await assert.rejects(
    spark.encodeTexture(image, { ...options, outputTexture: { ...single, target: "3d" }, outputLayer: 0 }),
    /Unsupported outputTexture target/
  )
  assert.equal((await spark.encodeTexture(image, { ...options, outputTexture: single, outputLayer: 0 })).texture, single.texture)

  // The caller's bindings survive an encode into an array or a cube map.
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, array)
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube)
  await spark.encodeTexture(image, { ...options, outputTexture: arrayDesc, outputLayer: 2 })
  await spark.encodeTexture(image, { ...options, outputTexture: cubeDesc, outputLayer: 5 })
  assert.equal(gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY), array, "TEXTURE_BINDING_2D_ARRAY was changed")
  assert.equal(gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP), cube, "TEXTURE_BINDING_CUBE_MAP was changed")

  // Without outputLayer a layered texture is only a hint and is never reused.
  const fresh = await spark.encodeTexture(image, { ...options, outputTexture: arrayDesc })
  assert.ok(fresh.texture !== array, "a layered hint should allocate a fresh texture")
  assert.equal(fresh.layerCount, undefined, "a fresh texture is a plain 2D texture")

  for (const texture of [single.texture, array, cube, fresh.texture]) gl.deleteTexture(texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// A texture atlas is filled one rectangle per encode.
test("SparkGL: outputOrigin fills the tiles of an atlas", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const tile = 16
  const origins = [
    { x: 0, y: 0 },
    { x: 16, y: 0 },
    { x: 0, y: 16 },
    { x: 16, y: 16 }
  ]
  const images = await Promise.all(origins.map((_, i) => makeNoiseImage(tile, tile, i + 1)))
  const replacement = await makeNoiseImage(tile, tile, 99)
  const refs = []
  for (const image of images) refs.push(await spark.encodeTexture(image, options))
  const replacementRef = await spark.encodeTexture(replacement, options)

  const atlas = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, atlas)
  gl.texStorage2D(gl.TEXTURE_2D, 1, refs[0].format, 32, 32)
  const atlasDesc = { texture: atlas, width: 32, height: 32, mipmapCount: 1, format: refs[0].format }

  // Fill the tiles in reverse order.
  for (let i = origins.length - 1; i >= 0; i--) {
    const result = await spark.encodeTexture(images[i], { ...options, outputTexture: atlasDesc, outputOrigin: origins[i] })
    assert.equal(result.texture, atlas, `tile ${i} did not write into the atlas`)
    assert.equal(result.width, 32, "result should describe the atlas")
    assert.equal(result.height, 32, "result should describe the atlas")
  }

  const check = (expectedRefs, label) => {
    const pixels = readMipLevel(gl, atlas, 0, 32, 32)
    for (let i = 0; i < origins.length; i++) {
      const actual = cropRGBA(pixels, 32, origins[i].x, origins[i].y, tile, tile)
      const expected = readMipLevel(gl, expectedRefs[i].texture, 0, tile, tile)
      const diff = firstDifference(actual, expected)
      assert.ok(!diff, `${label}: tile ${i}: ${diff}`)
    }
  }
  check(refs, "initial")

  // Overwriting one tile leaves the others untouched.
  await spark.encodeTexture(replacement, { ...options, outputTexture: atlasDesc, outputOrigin: origins[1] })
  check([refs[0], replacementRef, refs[2], refs[3]], "after overwrite")

  for (const texture of [...refs.map(r => r.texture), replacementRef.texture, atlas]) gl.deleteTexture(texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// The mip levels of an atlas are written one tile at a time, with the origin in texels of the level.
test("SparkGL: outputOrigin and outputMipLevel fill the levels of an atlas", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const origins = [
    { x: 0, y: 0 },
    { x: 16, y: 0 },
    { x: 0, y: 16 },
    { x: 16, y: 16 }
  ]
  const levels = 3 // The atlas is 32x32, 16x16 and 8x8, and the tiles are 16x16, 8x8 and 4x4.

  // refs[level][tile] is the image encoded on its own.
  const refs = []
  for (let level = 0; level < levels; level++) {
    const size = 16 >> level
    refs.push([])
    for (let i = 0; i < origins.length; i++) {
      const image = await makeNoiseImage(size, size, 10 * level + i + 1)
      refs[level].push({ image, result: await spark.encodeTexture(image, options) })
    }
  }

  const atlas = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, atlas)
  gl.texStorage2D(gl.TEXTURE_2D, levels, refs[0][0].result.format, 32, 32)
  const atlasDesc = { texture: atlas, width: 32, height: 32, mipmapCount: levels, format: refs[0][0].result.format }

  // Fill the levels from the smallest, and the tiles in reverse order.
  for (let level = levels - 1; level >= 0; level--) {
    for (let i = origins.length - 1; i >= 0; i--) {
      const outputOrigin = { x: origins[i].x >> level, y: origins[i].y >> level }
      const result = await spark.encodeTexture(refs[level][i].image, { ...options, outputTexture: atlasDesc, outputMipLevel: level, outputOrigin })
      assert.equal(result.texture, atlas, `level ${level} tile ${i} did not write into the atlas`)
    }
  }

  for (let level = 0; level < levels; level++) {
    const size = 32 >> level
    const tile = 16 >> level
    const pixels = readMipLevel(gl, atlas, level, size, size)
    for (let i = 0; i < origins.length; i++) {
      const actual = cropRGBA(pixels, size, origins[i].x >> level, origins[i].y >> level, tile, tile)
      const expected = readMipLevel(gl, refs[level][i].result.texture, 0, tile, tile)
      const diff = firstDifference(actual, expected)
      assert.ok(!diff, `level ${level} tile ${i}: ${diff}`)
    }
  }

  // The origin is in texels of the selected level, and has to fit in it and be block aligned there.
  const small = refs[1][0].image // 8x8
  const encode = extra => spark.encodeTexture(small, { ...options, ...extra })
  await assert.rejects(encode({ outputTexture: atlasDesc, outputMipLevel: 1, outputOrigin: { x: 12, y: 0 } }), /does not fit/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputMipLevel: 1, outputOrigin: { x: 2, y: 0 } }), /multiple of the block size/)
  assert.equal((await encode({ outputTexture: atlasDesc, outputMipLevel: 1, outputOrigin: { x: 8, y: 8 } })).texture, atlas)
  // Mipmaps cannot be generated into a rectangle, even with an explicit level.
  await assert.rejects(
    encode({ outputTexture: atlasDesc, outputMipLevel: 0, outputOrigin: { x: 0, y: 0 }, mips: true }),
    /cannot be combined with mipmap generation/
  )

  for (const texture of [...refs.flat().map(r => r.result.texture), atlas]) gl.deleteTexture(texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: outputOrigin fills the tiles of a texture array layer", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const image = await makeNoiseImage(16, 16, 5)
  const ref = await spark.encodeTexture(image, options)

  const array = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, array)
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, ref.format, 32, 32, 2)
  const desc = { texture: array, width: 32, height: 32, mipmapCount: 1, format: ref.format, target: "2d-array", layerCount: 2 }
  await spark.encodeTexture(image, { ...options, outputTexture: desc, outputLayer: 1, outputOrigin: { x: 16, y: 16 } })

  const pixels = readLayer(gl, array, "array", 1, 0, 32, 32)
  const diff = firstDifference(cropRGBA(pixels, 32, 16, 16, 16, 16), readMipLevel(gl, ref.texture, 0, 16, 16))
  assert.ok(!diff, diff)

  for (const texture of [ref.texture, array]) gl.deleteTexture(texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: outputOrigin validates the output texture", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  const options = { format: "rgb" }
  const image = await makeNoiseImage(16, 16, 1)
  const single = await spark.encodeTexture(image, options)

  const atlas = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, atlas)
  gl.texStorage2D(gl.TEXTURE_2D, 1, single.format, 32, 32)
  const atlasDesc = { texture: atlas, width: 32, height: 32, mipmapCount: 1, format: single.format }
  const encode = extra => spark.encodeTexture(image, { ...options, ...extra })

  await assert.rejects(encode({ outputOrigin: { x: 0, y: 0 } }), /requires an outputTexture/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputOrigin: { x: 16, y: 32 } }), /does not fit/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputOrigin: { x: 20, y: 0 } }), /does not fit/)
  await assert.rejects(encode({ outputTexture: single, outputOrigin: { x: 4, y: 0 } }), /does not fit/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputOrigin: { x: 2, y: 0 } }), /multiple of the block size/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputOrigin: { x: -4, y: 0 } }), /non-negative integer/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputOrigin: 0 }), /must be an object/)
  await assert.rejects(encode({ outputTexture: atlasDesc, outputOrigin: { x: 0, y: 0 }, mips: true }), /cannot be combined with mipmap generation/)

  // A missing coordinate is 0, and an exact fit works.
  assert.equal((await encode({ outputTexture: atlasDesc, outputOrigin: { x: 16 } })).texture, atlas)
  assert.equal((await encode({ outputTexture: single, outputOrigin: {} })).texture, single.texture)

  for (const texture of [single.texture, atlas]) gl.deleteTexture(texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: resolveFormat matches the format encodeTexture produces", async () => {
  const tracker = createGL()
  const spark = SparkGL.create(tracker.gl)
  const image = await makeNoiseImage(16, 16, 1)

  // Every device has a format for these, so resolveFormat must not fail.
  const required = [{}, { format: "rgb", preferLowQuality: true }, { format: "rgba" }, { format: "rgb", srgb: true }]
  // Some devices lack these.
  const optional = [{ format: "rg" }, { format: "r" }]

  for (const options of [...required, ...optional]) {
    let resolved
    try {
      resolved = spark.resolveFormat(options)
    } catch (e) {
      if (required.includes(options) || !/Unsupported format/.test(e.message)) throw e
      continue
    }
    const result = await spark.encodeTexture(image, options)
    assert.equal(resolved.format, result.format, `format for ${JSON.stringify(options)}`)
    assert.equal(resolved.sparkFormat, result.sparkFormat, "spark format")
    assert.equal(resolved.srgb, !!result.srgb, "srgb flag")
    tracker.gl.deleteTexture(result.texture)
  }
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

// The source is a texture that the caller renders into and reuses for every face.
for (const options of [{ format: "rgb" }, { format: "rgb", srgb: true, mips: true }]) {
  test(`SparkGL: outputLayer encodes a reused texture source into cube faces (mips: ${!!options.mips})`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl, { cacheTempResources: true })
    const images = await Promise.all(Array.from({ length: 6 }, (_, i) => makeNoiseImage(64, 64, i + 1)))

    const refs = []
    for (const image of images) refs.push(await spark.encodeTexture(image, options))

    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture)
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, refs[0].mipmapCount, refs[0].format, 64, 64)
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null)
    const output = { texture, width: 64, height: 64, mipmapCount: refs[0].mipmapCount, format: refs[0].format, target: "cube" }

    const source = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, source)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 64, 64)

    for (let face = 0; face < 6; face++) {
      gl.bindTexture(gl.TEXTURE_2D, source)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, images[face])
      await spark.encodeTexture({ texture: source, width: 64, height: 64 }, { ...options, outputTexture: output, outputLayer: face })
    }

    for (let face = 0; face < 6; face++) {
      for (let level = 0; level < output.mipmapCount; level++) {
        const size = Math.max(1, 64 >> level)
        const actual = readLayer(gl, texture, "cube", face, level, size, size)
        const expected = readMipLevel(gl, refs[face].texture, level, size, size)
        const diff = firstDifference(actual, expected)
        assert.ok(!diff, `face ${face} level ${level}: ${diff}`)
      }
    }

    for (const ref of refs) gl.deleteTexture(ref.texture)
    gl.deleteTexture(texture)
    gl.deleteTexture(source)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}

const srgbToLinearValue = v => {
  const c = v / 255
  return 255 * (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
}

// The texels of a size x size image that are not on its border.
function interior(pixels, size) {
  const result = []
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) result.push(...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4))
  }
  return Uint8Array.from(result)
}

// Mipmaps are generated by Spark and not by gl.generateMipmap, so that sRGB images are filtered in
// linear space. Compressed sRGB textures return linear values when sampled, so the expected value
// of a texel that averages two colors is the average of their linear values.
for (const mipmapFilter of ["box", "sharp"]) {
  test(`SparkGL: ${mipmapFilter} filtered mipmaps average sRGB colors in linear space`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl)
    const a = [200, 40, 10]
    const b = [20, 160, 230]
    // One texel wide stripes, so that every texel of the next levels averages both colors.
    const image = await makePixelImage(64, 64, (x, y) => [...(y & 1 ? a : b), 255])

    const framebuffer = gl.createFramebuffer()

    for (const srgb of [true, false]) {
      // Keep the caller's state, the filter renders to its own framebuffer.
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.viewport(1, 2, 3, 4)

      const result = await spark.encodeTexture(image, { format: "rgb", srgb, mips: true, mipmapFilter })
      assert.equal(gl.getParameter(gl.FRAMEBUFFER_BINDING), framebuffer, "framebuffer binding was changed")
      assert.equal(gl.getParameter(gl.VIEWPORT).join(), "1,2,3,4", "viewport was changed")
      assert.equal(result.mipmapCount, 5)

      const expected = [0, 1, 2].map(c => Math.round(srgb ? (srgbToLinearValue(a[c]) + srgbToLinearValue(b[c])) / 2 : (a[c] + b[c]) / 2))
      for (let level = 1; level < result.mipmapCount; level++) {
        const size = 64 >> level
        let pixels = readMipLevel(gl, result.texture, level, size, size)
        // The sharp filter is wider and clamps at the edges of the image, so only look at the texels around the center.
        if (mipmapFilter === "sharp") pixels = interior(pixels, size)
        assertSolid(pixels, expected, `srgb=${srgb} level ${level}`, 6)
      }
      gl.deleteTexture(result.texture)
    }

    gl.deleteFramebuffer(framebuffer)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}

test("SparkGL: mipmaps of odd sized levels keep colors", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl, { cacheTempResources: true })
  const color = [200, 100, 50]
  const image = await makePixelImage(36, 20, () => [...color, 255])

  // The levels are 36x20, 18x10, 9x5, 4x2.
  for (const mipmapFilter of ["box", "sharp"]) {
    const result = await spark.encodeTexture(image, { format: "rgb", srgb: true, mips: true, mipmapFilter })
    assert.equal(result.mipmapCount, 4)
    const expected = color.map(c => Math.round(srgbToLinearValue(c)))
    const sizes = [
      [36, 20],
      [18, 10],
      [9, 5],
      [4, 2]
    ]
    sizes.forEach(([w, h], level) => assertSolid(readMipLevel(gl, result.texture, level, w, h), expected, `${mipmapFilter} level ${level}`, 6))
    gl.deleteTexture(result.texture)
  }

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: mipmaps of images with alpha are weighted by alpha", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  // The left 7 columns are opaque white, the rest is transparent black.
  const image = await makePixelImage(16, 16, x => (x < 7 ? [255, 255, 255, 255] : [0, 0, 0, 0]))

  const result = await spark.encodeTexture(image, { format: "rgba", mips: true })
  const level1 = readMipLevel(gl, result.texture, 1, 8, 8)
  for (let y = 0; y < 8; y++) {
    const texel = x => level1.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)
    // Texel 3 covers one opaque and one transparent column: the color is not darkened by the transparent one.
    assert.ok(texel(3)[0] >= 247 && Math.abs(texel(3)[3] - 128) <= 8, `row ${y} mixed texel is ${Array.from(texel(3))}`)
    assert.ok(texel(2)[0] >= 247 && texel(2)[3] >= 247, `row ${y} opaque texel is ${Array.from(texel(2))}`)
    assert.ok(texel(4)[3] <= 8, `row ${y} transparent texel is ${Array.from(texel(4))}`)
  }

  gl.deleteTexture(result.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkGL: mipsAlphaScale applies a different scale to each mip level", async () => {
  const tracker = createGL()
  const gl = tracker.gl
  const spark = SparkGL.create(gl)
  // Solid white at 50% alpha; levels are 32, 16, 8, 4.
  const image = await makePixelImage(32, 32, () => [255, 255, 255, 128])

  const result = await spark.encodeTexture(image, { format: "rgba", mips: true, mipsAlphaScale: [1.0, 0.5] })
  assert.equal(result.mipmapCount, 4)
  // Each level is derived from the previous one, so the scales compound.
  const expected = [128, 128, 64, 32]
  expected.forEach((alpha, level) => {
    const size = 32 >> level
    const pixels = readMipLevel(gl, result.texture, level, size, size)
    for (let i = 3; i < pixels.length; i += 4) {
      assert.ok(Math.abs(pixels[i] - alpha) <= 8, `level ${level} alpha is ${pixels[i]}, expected ${alpha}`)
    }
  })

  gl.deleteTexture(result.texture)
  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

for (const mipmapFilter of [undefined, "box", "sharp"]) {
  test(`SparkGL: mipmaps of non power of two images use an exact box filter (${mipmapFilter ?? "default"})`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl)

    // A white column and a white row on black. The base level of a compressed texture is a multiple of 4, but the
    // levels below are not: 60x28, 30x14, 15x7, 7x3, 3x1.
    const width = 60
    const height = 28
    const pixel = (x, y) => (x === 21 || y === 9 ? 255 : 0)
    const image = await makePixelImage(width, height, (x, y) => [pixel(x, y), pixel(x, y), pixel(x, y), 255])
    let reference = Float64Array.from({ length: width * height }, (_, i) => pixel(i % width, Math.floor(i / width)) / 255)

    const result = await spark.encodeTexture(image, { format: "rgb", mips: true, mipmapFilter })
    assert.equal(result.mipmapCount, 5)

    let w = width
    let h = height
    for (let level = 1; level < result.mipmapCount; level++) {
      reference = boxNextLevel(reference, w, h)
      w = Math.floor(w / 2)
      h = Math.floor(h / 2)
      const pixels = readMipLevel(gl, result.texture, level, w, h)
      for (let i = 0; i < w * h; i++) {
        const expected = Math.round(reference[i] * 255)
        assert.ok(
          Math.abs(pixels[i * 4] - expected) <= 10,
          `level ${level} texel (${i % w}, ${Math.floor(i / w)}) is ${pixels[i * 4]}, expected ${expected}`
        )
      }
    }

    gl.deleteTexture(result.texture)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}

// A bright column at the left edge: the sharp filter reads one texel past it, which is the edge texel when clamping or
// mirroring, and the opposite (dark) edge when repeating. Expected level 1 values at the left edge: 0.5 * 255 for clamp
// and mirror, and 0.625 * 255 for repeat.
for (const [wrap, expected] of [
  [undefined, 128],
  ["clamp", 128],
  ["mirror", 128],
  ["repeat", 159]
]) {
  test(`SparkGL: the sharp mipmap filter honors the wrap mode (${wrap ?? "default"})`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl)

    const image = await makePixelImage(16, 16, x => (x === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
    const result = await spark.encodeTexture(image, { format: "rgb", mips: true, wrap })
    const pixels = readMipLevel(gl, result.texture, 1, 8, 8)
    for (let y = 0; y < 8; y++) {
      const value = pixels[y * 8 * 4]
      assert.ok(Math.abs(value - expected) <= 12, `level 1 texel (0, ${y}) is ${value}, expected ${expected}`)
    }

    gl.deleteTexture(result.texture)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}

// The wrap mode of the result is what WebGL, and three.js with external textures, sample with.
for (const [wrap, expected] of [
  [undefined, "CLAMP_TO_EDGE"],
  ["clamp", "CLAMP_TO_EDGE"],
  ["mirror", "MIRRORED_REPEAT"],
  ["repeat", "REPEAT"]
]) {
  test(`SparkGL: wrap mode of the created texture (${wrap ?? "default"})`, async () => {
    const tracker = createGL()
    const gl = tracker.gl
    const spark = SparkGL.create(gl)

    const image = await makePixelImage(16, 16, () => [255, 255, 255, 255])
    const result = await spark.encodeTexture(image, { format: "rgb", wrap })
    gl.bindTexture(gl.TEXTURE_2D, result.texture)
    assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S), gl[expected])
    assert.equal(gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T), gl[expected])

    gl.deleteTexture(result.texture)
    await spark.dispose()
    assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
  })
}
