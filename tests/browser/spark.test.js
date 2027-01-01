import { Spark } from "../../src/index.js"
import {
  test,
  assert,
  skip,
  makeTestImage,
  makeSolidImage,
  makeTwoToneImage,
  makeNoiseImage,
  firstDifference,
  makePixelImage,
  boxNextLevel
} from "../harness.js"

async function createDevice() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) skip("WebGPU not available")
  const requiredFeatures = Spark.getRequiredFeatures(adapter)
  const device = await adapter.requestDevice({ requiredFeatures })
  return device
}

// Run fn inside a validation error scope and fail if any error was reported.
async function expectNoValidationErrors(device, fn) {
  device.pushErrorScope("validation")
  await fn()
  await device.queue.onSubmittedWorkDone()
  const error = await device.popErrorScope()
  assert.ok(!error, `WebGPU validation error: ${error?.message}`)
}

test("Spark: dispose frees resources without throwing", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device, { cacheTempResources: true })
  const formats = spark.getSupportedFormats()
  assert.ok(formats.length > 0, "no supported formats")

  const image = await makeTestImage()
  await expectNoValidationErrors(device, async () => {
    const texture = await spark.encodeTexture(image, { format: formats[0], generateMipmaps: true })
    assert.ok(texture instanceof GPUTexture, "encode produced no texture")
    texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

// The cached input texture is reused by encodes of the same size, whatever their color space.
for (const order of [
  [false, true],
  [true, false]
]) {
  test(`Spark: cached resources are reused across color spaces (srgb ${order.join(" then ")})`, async () => {
    const device = await createDevice()
    const spark = await Spark.create(device, { cacheTempResources: true })

    const image = await makeTestImage()
    await expectNoValidationErrors(device, async () => {
      for (const srgb of order) {
        const texture = await spark.encodeTexture(image, { format: "rgb", srgb, generateMipmaps: true })
        texture.destroy()
      }
      spark.dispose()
    })
    device.destroy()
  })
}

test("Spark: dispose before any encode does not throw", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device)
  await expectNoValidationErrors(device, async () => {
    spark.dispose()
  })
  device.destroy()
})

test("Spark: dispose with timestamp queries enabled", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device, { useTimestampQueries: true })
  await expectNoValidationErrors(device, async () => {
    spark.dispose()
  })
  device.destroy()
})

// Count texture/buffer allocations made through the device.
function countAllocations(device) {
  const counts = { textures: 0, buffers: 0 }
  const createTexture = device.createTexture.bind(device)
  const createBuffer = device.createBuffer.bind(device)
  device.createTexture = desc => {
    counts.textures++
    return createTexture(desc)
  }
  device.createBuffer = desc => {
    counts.buffers++
    return createBuffer(desc)
  }
  return counts
}

test("Spark: minSize allocates once for a sequence of growing encodes", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device, { cacheTempResources: { minSize: 512 } })
  const format = "rgb"

  await expectNoValidationErrors(device, async () => {
    const first = await spark.encodeTexture(await makeTestImage(64, 64), { format })
    first.destroy()

    const counts = countAllocations(device)
    for (const size of [128, 256, 512]) {
      const result = await spark.encodeTexture(await makeTestImage(size, size), { format })
      result.destroy()
    }
    // Per encode: the output texture and the source texture (exact size, so reallocated for
    // each new size). The output buffer must not be reallocated.
    assert.equal(counts.textures, 6, `unexpected texture allocations: ${counts.textures}`)
    assert.equal(counts.buffers, 0, `unexpected buffer allocations: ${counts.buffers}`)
    spark.dispose()
  })
  device.destroy()
})

test("Spark: allocateMipmaps avoids reallocation when mipmaps are requested later", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device, { cacheTempResources: { minSize: 64, allocateMipmaps: true } })
  const format = "rgb"

  await expectNoValidationErrors(device, async () => {
    const flat = await spark.encodeTexture(await makeTestImage(64, 64), { format })
    flat.destroy()

    const counts = countAllocations(device)
    const mipped = await spark.encodeTexture(await makeTestImage(64, 64), { format, generateMipmaps: true })
    mipped.destroy()
    assert.equal(counts.textures, 1, `unexpected texture allocations: ${counts.textures}`)
    assert.equal(counts.buffers, 0, `unexpected buffer allocations: ${counts.buffers}`)
    spark.dispose()
  })
  device.destroy()
})

// Decode one mip level of a compressed texture to RGBA8 by sampling it in a render pass.
// Copy a w x h rectangle out of RGBA pixels that are `stride` texels wide.
function cropRGBA(pixels, stride, x, y, w, h) {
  const out = new Uint8Array(w * h * 4)
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * stride + x) * 4
    out.set(pixels.subarray(start, start + w * 4), row * w * 4)
  }
  return out
}

async function readTexture(device, texture, width, height, level = 0, layer = 0) {
  const module = device.createShaderModule({
    code: `
      @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
        return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
      }
      @group(0) @binding(0) var t: texture_2d<f32>;
      @fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
        return textureLoad(t, vec2i(pos.xy), 0);
      }`
  })
  const pipeline = await device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
  })
  const target = device.createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
  })
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256
  const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      {
        binding: 0,
        resource: texture.createView({ dimension: "2d", baseMipLevel: level, mipLevelCount: 1, baseArrayLayer: layer, arrayLayerCount: 1 })
      }
    ]
  })

  const encoder = device.createCommandEncoder()
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }]
  })
  pass.setPipeline(pipeline)
  pass.setBindGroup(0, bindGroup)
  pass.draw(3)
  pass.end()
  encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height])
  device.queue.submit([encoder.finish()])

  await buffer.mapAsync(GPUMapMode.READ)
  const mapped = new Uint8Array(buffer.getMappedRange())
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    pixels.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4)
  }
  buffer.unmap()
  buffer.destroy()
  target.destroy()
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

test("Spark: concurrent encodes with cacheTempResources do not interfere", async () => {
  const device = await createDevice()
  // No preload: the first encode waits for the pipeline to compile, which is when a
  // concurrent encode can reuse or reallocate the cached resources underneath it.
  const spark = await Spark.create(device, { cacheTempResources: true })
  const format = "rgb"

  await expectNoValidationErrors(device, async () => {
    const [red, green] = await Promise.all([
      spark.encodeTexture(await makeSolidImage(64, "#ff0000"), { format }),
      spark.encodeTexture(await makeSolidImage(128, "#00ff00"), { format })
    ])
    assertSolid(await readTexture(device, red, 64, 64), [255, 0, 0], "red")
    assertSolid(await readTexture(device, green, 128, 128), [0, 255, 0], "green")
    red.destroy()
    green.destroy()
    spark.dispose()
  })
  device.destroy()
})

function assertAlpha(pixels, expected, label, tolerance = 8) {
  for (let i = 3; i < pixels.length; i += 4) {
    if (Math.abs(pixels[i] - expected) > tolerance) {
      throw new Error(`${label}: pixel ${(i - 3) / 4} alpha is ${pixels[i]}, expected ${expected}`)
    }
  }
}

test("Spark: mipsAlphaScale applies a different scale to each mip level", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device)

  await expectNoValidationErrors(device, async () => {
    // Solid white at 50% alpha; levels are 32, 16, 8, 4.
    const image = await makeSolidImage(32, "rgba(255, 255, 255, 0.5)")
    const texture = await spark.encodeTexture(image, {
      format: "rgba",
      generateMipmaps: true,
      mipmapFilter: "box",
      mipsAlphaScale: [1.0, 0.5]
    })
    assert.equal(texture.mipLevelCount, 4, "unexpected mip count")

    // Each level is derived from the previous one, so the scales compound:
    // level 1 = 128 * 1.0, level 2 = 128 * 0.5, level 3 = 64 * 0.5 (last scale repeats).
    assertAlpha(await readTexture(device, texture, 32, 32, 0), 128, "level 0")
    assertAlpha(await readTexture(device, texture, 16, 16, 1), 128, "level 1")
    assertAlpha(await readTexture(device, texture, 8, 8, 2), 64, "level 2")
    assertAlpha(await readTexture(device, texture, 4, 4, 3), 32, "level 3")
    texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

function pixelAt(pixels, width, x, y) {
  const i = (y * width + x) * 4
  return [pixels[i], pixels[i + 1], pixels[i + 2]]
}

function assertColor([r, g, b], [er, eg, eb], label, tolerance = 8) {
  assert.ok(
    Math.abs(r - er) <= tolerance && Math.abs(g - eg) <= tolerance && Math.abs(b - eb) <= tolerance,
    `${label}: got (${r}, ${g}, ${b}), expected (${er}, ${eg}, ${eb})`
  )
}

test("Spark: cached resources are not reused for a smaller image with flipY", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device, { cacheTempResources: true })
  const format = "rgb"

  await expectNoValidationErrors(device, async () => {
    // Top half red, bottom half green. flipY goes through the cached tmp texture.
    const big = await spark.encodeTexture(await makeTwoToneImage(128, "#ff0000", "#00ff00"), { format, flipY: true })
    big.destroy()

    const small = await spark.encodeTexture(await makeTwoToneImage(64, "#ff0000", "#00ff00"), { format, flipY: true })
    const pixels = await readTexture(device, small, 64, 64)
    // Flipped: row 0 of the texture is the bottom (green) half of the image.
    assertColor(pixelAt(pixels, 64, 0, 0), [0, 255, 0], "top-left")
    assertColor(pixelAt(pixels, 64, 63, 0), [0, 255, 0], "top-right")
    assertColor(pixelAt(pixels, 64, 0, 63), [255, 0, 0], "bottom-left")
    assertColor(pixelAt(pixels, 64, 63, 63), [255, 0, 0], "bottom-right")
    small.destroy()
    spark.dispose()
  })
  device.destroy()
})

const CONSISTENCY_SHAPES = [
  [1024, 256],
  [128, 64]
]

// Encode each shape with mipmaps and decode every level.
async function encodeAndDecodeAll(device, spark, images, options) {
  const results = []
  for (const image of images) {
    const texture = await spark.encodeTexture(image, { format: "rgb", generateMipmaps: true, ...options })
    const levels = []
    for (let level = 0; level < texture.mipLevelCount; level++) {
      const w = Math.max(1, image.width >> level)
      const h = Math.max(1, image.height >> level)
      levels.push(await readTexture(device, texture, w, h, level))
    }
    texture.destroy()
    results.push(levels)
  }
  return results
}

for (const mipmapFilter of ["box", "sharp"]) {
  test(`Spark: cacheTempResources does not change the encoded result (${mipmapFilter} filter)`, async () => {
    const device = await createDevice()
    const images = await Promise.all(CONSISTENCY_SHAPES.map(([w, h], i) => makeNoiseImage(w, h, i + 1)))

    await expectNoValidationErrors(device, async () => {
      const plain = await Spark.create(device)
      const expected = await encodeAndDecodeAll(device, plain, images, { mipmapFilter })
      plain.dispose()

      // Size the cache with a large, contrasting encode first, then encode the test shapes.
      const cached = await Spark.create(device, { cacheTempResources: true })
      const big = await cached.encodeTexture(await makeSolidImage(1024, "#ff00ff"), { format: "rgb", generateMipmaps: true })
      big.destroy()
      const actual = await encodeAndDecodeAll(device, cached, images, { mipmapFilter })
      cached.dispose()

      for (let i = 0; i < images.length; i++) {
        assert.equal(actual[i].length, expected[i].length, `mip count differs for ${images[i].width}x${images[i].height}`)
        for (let level = 0; level < expected[i].length; level++) {
          const diff = firstDifference(actual[i][level], expected[i][level])
          assert.ok(!diff, `${images[i].width}x${images[i].height} level ${level}: ${diff}`)
        }
      }
    })
    device.destroy()
  })
}

// Decode all `count` levels of a texture starting at `level`, given the size of that level.
async function readLevels(device, texture, level, width, height, count) {
  const levels = []
  for (let i = 0; i < count; i++) {
    levels.push(await readTexture(device, texture, Math.max(1, width >> i), Math.max(1, height >> i), level + i))
  }
  return levels
}

test("Spark: outputMipLevel fills one mip chain across several encodes", async () => {
  const device = await createDevice()
  const options = { format: "rgb" }
  const base = await makeNoiseImage(256, 128, 1)
  const preview = await makeNoiseImage(64, 32, 2)
  const full = await makeNoiseImage(256, 128, 3)

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)

    // References: each image encoded on its own.
    const baseRef = await spark.encodeTexture(base, { ...options, mips: true })
    const previewRef = await spark.encodeTexture(preview, { ...options, mips: true })
    const fullRef = await spark.encodeTexture(full, options)
    assert.equal(baseRef.mipLevelCount, 2 + previewRef.mipLevelCount)

    // The chain to fill, initially holding `base` at every level.
    const chain = await spark.encodeTexture(base, { ...options, mips: true })

    // Pass 1: the preview and its mipmaps go to levels 2 and below.
    const pass1 = await spark.encodeTexture(preview, { ...options, mips: true, outputTexture: chain, outputMipLevel: 2 })
    assert.equal(pass1, chain, "pass 1 did not write into the output texture")

    // Pass 2: the full image, without mipmaps, goes to level 0 only.
    const pass2 = await spark.encodeTexture(full, { ...options, outputTexture: chain, outputMipLevel: 0 })
    assert.equal(pass2, chain, "pass 2 did not write into the output texture")

    // Level 0 comes from pass 2, level 1 is untouched, levels 2.. come from pass 1.
    const actual = await readLevels(device, chain, 0, 256, 128, chain.mipLevelCount)
    const expected = [
      ...(await readLevels(device, fullRef, 0, 256, 128, 1)),
      ...(await readLevels(device, baseRef, 1, 128, 64, 1)),
      ...(await readLevels(device, previewRef, 0, 64, 32, previewRef.mipLevelCount))
    ]
    for (let level = 0; level < expected.length; level++) {
      const diff = firstDifference(actual[level], expected[level])
      assert.ok(!diff, `level ${level}: ${diff}`)
    }

    for (const texture of [baseRef, previewRef, fullRef, chain]) texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

test("Spark: outputMipLevel validates the output texture", async () => {
  const device = await createDevice()
  const options = { format: "rgb" }
  const image = await makeNoiseImage(64, 32, 1)

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)
    const single = await spark.encodeTexture(image, options) // 64x32, one level

    // Level 1 of `single` is 32x16, not 64x32.
    await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: single, outputMipLevel: 1 }), /does not fit/)
    // No room for the mip chain below level 0.
    await assert.rejects(spark.encodeTexture(image, { ...options, mips: true, outputTexture: single, outputMipLevel: 0 }), /does not fit/)
    await assert.rejects(spark.encodeTexture(image, { ...options, outputMipLevel: 0 }), /requires an outputTexture/)
    await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: single, outputMipLevel: -1 }), /non-negative integer/)

    // Levels smaller than a block are accepted: the 4-texel rounding only applies to level 0.
    const chain = await spark.encodeTexture(image, { ...options, mipmapCount: 7 })
    assert.equal(await spark.encodeTexture(await makeNoiseImage(2, 1, 2), { ...options, outputTexture: chain, outputMipLevel: 5 }), chain)
    assert.equal(await spark.encodeTexture(await makeNoiseImage(1, 1, 3), { ...options, outputTexture: chain, outputMipLevel: 6 }), chain)
    chain.destroy()

    // A texture spark cannot copy into is rejected too.
    const readOnly = device.createTexture({ size: [64, 32], format: single.format, usage: GPUTextureUsage.TEXTURE_BINDING })
    await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: readOnly, outputMipLevel: 0 }), /does not fit/)

    // Without outputMipLevel a mismatch is not an error: a fresh texture is returned.
    const fresh = await spark.encodeTexture(image, { ...options, mips: true, outputTexture: single })
    assert.ok(fresh !== single, "a mismatched hint should allocate a fresh texture")
    // And an exact match is reused.
    const reused = await spark.encodeTexture(image, { ...options, outputTexture: single })
    assert.equal(reused, single, "a matching hint should be reused")

    for (const texture of [single, fresh, readOnly]) texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

test("Spark: mipmapCount limits the generated chain", async () => {
  const device = await createDevice()
  const image = await makeNoiseImage(64, 32, 1)
  const options = { format: "rgb", mips: true }

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)
    const full = await spark.encodeTexture(image, options)
    assert.equal(full.mipLevelCount, 5, "default chain should stop at 4x4")
    const partial = await spark.encodeTexture(image, { ...options, mipmapCount: 3 })
    assert.equal(partial.mipLevelCount, 3)
    const tiny = await spark.encodeTexture(image, { ...options, mipmapCount: 99 })
    assert.equal(tiny.mipLevelCount, 7, "explicit count should be clamped to the chain down to 1x1")

    const expected = await readLevels(device, full, 0, 64, 32, 3)
    const actual = await readLevels(device, partial, 0, 64, 32, 3)
    for (let level = 0; level < 3; level++) {
      const diff = firstDifference(actual[level], expected[level])
      assert.ok(!diff, `level ${level}: ${diff}`)
    }
    const tinyLevels = await readLevels(device, tiny, 0, 64, 32, 7)
    const fullLevels = await readLevels(device, full, 0, 64, 32, 5)
    for (let level = 0; level < 5; level++) {
      const diff = firstDifference(tinyLevels[level], fullLevels[level])
      assert.ok(!diff, `level ${level}: ${diff}`)
    }
    assert.equal(tinyLevels[6].length, 4)

    await assert.rejects(spark.encodeTexture(image, { ...options, mipmapCount: 0 }), /positive integer/)
    await assert.rejects(spark.encodeTexture(image, { ...options, mipmapCount: 1.5 }), /positive integer/)

    for (const texture of [full, partial, tiny]) texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

test("Spark: a caller-supplied mip chain is encoded one level per call", async () => {
  const device = await createDevice()
  const options = { format: "rgb" }
  const levelCount = 4
  const images = []
  for (let level = 0; level < levelCount; level++) {
    images.push(await makeNoiseImage(64 >> level, 32 >> level, level + 1))
  }

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)

    // First call allocates the chain and encodes level 0 only; the rest come one level per call.
    const chain = await spark.encodeTexture(images[0], { ...options, mipmapCount: levelCount })
    assert.equal(chain.mipLevelCount, levelCount)
    for (let level = 1; level < levelCount; level++) {
      const result = await spark.encodeTexture(images[level], { ...options, outputTexture: chain, outputMipLevel: level })
      assert.equal(result, chain)
    }

    // Every level matches the image encoded on its own.
    for (let level = 0; level < levelCount; level++) {
      const single = await spark.encodeTexture(images[level], options)
      const w = 64 >> level
      const h = 32 >> level
      const diff = firstDifference(await readTexture(device, chain, w, h, level), await readTexture(device, single, w, h, 0))
      assert.ok(!diff, `level ${level}: ${diff}`)
      single.destroy()
    }

    chain.destroy()
    spark.dispose()
  })
  device.destroy()
})

// Texture arrays and cube maps (a 2D texture with 6 layers) are filled one layer per encode.
for (const [name, layerCount] of [
  ["texture array", 3],
  ["cube map", 6]
]) {
  test(`Spark: outputLayer fills the layers of a ${name}`, async () => {
    const device = await createDevice()
    const options = { format: "rgb", mips: true }
    const images = await Promise.all(Array.from({ length: layerCount }, (_, i) => makeNoiseImage(64, 64, i + 1)))

    await expectNoValidationErrors(device, async () => {
      const spark = await Spark.create(device)
      const refs = []
      for (const image of images) refs.push(await spark.encodeTexture(image, options))

      const array = device.createTexture({
        size: [64, 64, layerCount],
        mipLevelCount: refs[0].mipLevelCount,
        format: refs[0].format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
      })
      if (layerCount === 6) array.createView({ dimension: "cube" })

      // Fill the layers in reverse order.
      for (let layer = layerCount - 1; layer >= 0; layer--) {
        const result = await spark.encodeTexture(images[layer], { ...options, outputTexture: array, outputLayer: layer })
        assert.equal(result, array, `layer ${layer} did not write into the output texture`)
      }

      for (let layer = 0; layer < layerCount; layer++) {
        for (let level = 0; level < array.mipLevelCount; level++) {
          const size = Math.max(1, 64 >> level)
          const actual = await readTexture(device, array, size, size, level, layer)
          const expected = await readTexture(device, refs[layer], size, size, level)
          const diff = firstDifference(actual, expected)
          assert.ok(!diff, `layer ${layer} level ${level}: ${diff}`)
        }
      }

      for (const texture of [...refs, array]) texture.destroy()
      spark.dispose()
    })
    device.destroy()
  })
}

test("Spark: outputLayer validates the output texture", async () => {
  const device = await createDevice()
  const options = { format: "rgb" }

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)
    const image = await makeNoiseImage(64, 64, 1)
    const single = await spark.encodeTexture(image, options)
    const array = device.createTexture({
      size: [64, 64, 3],
      format: single.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    })

    await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: array, outputLayer: 3 }), /does not fit/)
    await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: single, outputLayer: 1 }), /does not fit/)
    await assert.rejects(spark.encodeTexture(image, { ...options, outputLayer: 0 }), /requires an outputTexture/)
    await assert.rejects(spark.encodeTexture(image, { ...options, outputTexture: array, outputLayer: -1 }), /non-negative integer/)
    assert.equal(await spark.encodeTexture(image, { ...options, outputTexture: array, outputLayer: 2 }), array)
    assert.equal(await spark.encodeTexture(image, { ...options, outputTexture: single, outputLayer: 0 }), single)

    // Without outputLayer an array is only a hint, and a multi-layer texture is never reused.
    const fresh = await spark.encodeTexture(image, { ...options, outputTexture: array })
    assert.ok(fresh !== array, "a layered hint should allocate a fresh texture")

    for (const texture of [single, array, fresh]) texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

// A texture atlas is filled one rectangle per encode.
test("Spark: outputOrigin fills the tiles of an atlas", async () => {
  const device = await createDevice()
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

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)
    const refs = []
    for (const image of images) refs.push(await spark.encodeTexture(image, options))
    const replacementRef = await spark.encodeTexture(replacement, options)

    const atlas = device.createTexture({
      size: [32, 32],
      format: refs[0].format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    })

    // Fill the tiles in reverse order.
    for (let i = origins.length - 1; i >= 0; i--) {
      const result = await spark.encodeTexture(images[i], { ...options, outputTexture: atlas, outputOrigin: origins[i] })
      assert.equal(result, atlas, `tile ${i} did not write into the atlas`)
    }

    const check = async (expectedRefs, label) => {
      const pixels = await readTexture(device, atlas, 32, 32)
      for (let i = 0; i < origins.length; i++) {
        const actual = cropRGBA(pixels, 32, origins[i].x, origins[i].y, tile, tile)
        const expected = await readTexture(device, expectedRefs[i], tile, tile)
        const diff = firstDifference(actual, expected)
        assert.ok(!diff, `${label}: tile ${i}: ${diff}`)
      }
    }
    await check(refs, "initial")

    // Overwriting one tile leaves the others untouched.
    await spark.encodeTexture(replacement, { ...options, outputTexture: atlas, outputOrigin: origins[1] })
    await check([refs[0], replacementRef, refs[2], refs[3]], "after overwrite")

    for (const texture of [...refs, replacementRef, atlas]) texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

// The mip levels of an atlas are written one tile at a time, with the origin in texels of the level.
test("Spark: outputOrigin and outputMipLevel fill the levels of an atlas", async () => {
  const device = await createDevice()
  const options = { format: "rgb" }
  const origins = [
    { x: 0, y: 0 },
    { x: 16, y: 0 },
    { x: 0, y: 16 },
    { x: 16, y: 16 }
  ]
  const levels = 3 // The atlas is 32x32, 16x16 and 8x8, and the tiles are 16x16, 8x8 and 4x4.

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)
    const refs = []
    const first = await spark.encodeTexture(await makeNoiseImage(16, 16, 1), options)
    const atlas = device.createTexture({
      size: [32, 32],
      mipLevelCount: levels,
      format: first.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    })
    first.destroy()

    // refs[level][tile] is the image encoded on its own.
    for (let level = 0; level < levels; level++) {
      const size = 16 >> level
      refs.push([])
      for (let i = 0; i < origins.length; i++) {
        const image = await makeNoiseImage(size, size, 10 * level + i + 1)
        refs[level].push({ image, texture: await spark.encodeTexture(image, options) })
      }
    }

    // Fill the levels from the smallest, and the tiles in reverse order.
    for (let level = levels - 1; level >= 0; level--) {
      for (let i = origins.length - 1; i >= 0; i--) {
        const outputOrigin = { x: origins[i].x >> level, y: origins[i].y >> level }
        const result = await spark.encodeTexture(refs[level][i].image, { ...options, outputTexture: atlas, outputMipLevel: level, outputOrigin })
        assert.equal(result, atlas, `level ${level} tile ${i} did not write into the atlas`)
      }
    }

    for (let level = 0; level < levels; level++) {
      const size = 32 >> level
      const tile = 16 >> level
      const pixels = await readTexture(device, atlas, size, size, level)
      for (let i = 0; i < origins.length; i++) {
        const actual = cropRGBA(pixels, size, origins[i].x >> level, origins[i].y >> level, tile, tile)
        const expected = await readTexture(device, refs[level][i].texture, tile, tile)
        const diff = firstDifference(actual, expected)
        assert.ok(!diff, `level ${level} tile ${i}: ${diff}`)
      }
    }

    // The origin is in texels of the selected level, and has to fit in it and be block aligned there.
    const small = refs[1][0].image // 8x8
    const encode = extra => spark.encodeTexture(small, { ...options, ...extra })
    await assert.rejects(encode({ outputTexture: atlas, outputMipLevel: 1, outputOrigin: { x: 12, y: 0 } }), /does not fit/)
    await assert.rejects(encode({ outputTexture: atlas, outputMipLevel: 1, outputOrigin: { x: 2, y: 0 } }), /multiple of the block size/)
    assert.equal(await encode({ outputTexture: atlas, outputMipLevel: 1, outputOrigin: { x: 8, y: 8 } }), atlas)
    // Mipmaps cannot be generated into a rectangle, even with an explicit level.
    await assert.rejects(
      encode({ outputTexture: atlas, outputMipLevel: 0, outputOrigin: { x: 0, y: 0 }, mips: true }),
      /cannot be combined with mipmap generation/
    )

    for (const { texture } of refs.flat()) texture.destroy()
    atlas.destroy()
    spark.dispose()
  })
  device.destroy()
})

test("Spark: outputOrigin validates the output texture", async () => {
  const device = await createDevice()
  const options = { format: "rgb" }

  await expectNoValidationErrors(device, async () => {
    const spark = await Spark.create(device)
    const image = await makeNoiseImage(16, 16, 1)
    const single = await spark.encodeTexture(image, options)
    const atlas = device.createTexture({
      size: [32, 32],
      format: single.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    })
    const encode = extra => spark.encodeTexture(image, { ...options, ...extra })

    await assert.rejects(encode({ outputOrigin: { x: 0, y: 0 } }), /requires an outputTexture/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: 16, y: 32 } }), /does not fit/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: 20, y: 0 } }), /does not fit/)
    await assert.rejects(encode({ outputTexture: single, outputOrigin: { x: 4, y: 0 } }), /does not fit/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: 2, y: 0 } }), /multiple of the block size/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: 0, y: 6 } }), /multiple of the block size/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: -4, y: 0 } }), /non-negative integer/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: 1.5, y: 0 } }), /non-negative integer/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: [16, 0] }), /must be an object/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: 0 }), /must be an object/)
    await assert.rejects(encode({ outputTexture: atlas, outputOrigin: { x: 0, y: 0 }, mips: true }), /cannot be combined with mipmap generation/)

    // A missing coordinate is 0, and an exact fit works.
    assert.equal(await encode({ outputTexture: atlas, outputOrigin: { x: 16 } }), atlas)
    assert.equal(await encode({ outputTexture: atlas, outputOrigin: { y: 16 } }), atlas)
    assert.equal(await encode({ outputTexture: single, outputOrigin: {} }), single)

    for (const texture of [single, atlas]) texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

test("Spark: resolveFormat matches the format encodeTexture produces", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device)
  const image = await makeTestImage(16, 16)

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
    const texture = await spark.encodeTexture(image, options)
    assert.equal(resolved.format, texture.format, `format for ${JSON.stringify(options)}`)
    assert.equal(resolved.srgb, texture.format.endsWith("-srgb"), "srgb flag")
    assert.ok(resolved.blockSize === 8 || resolved.blockSize === 16, "block size")
    texture.destroy()
  }

  let error
  try {
    spark.resolveFormat({ format: "auto" })
  } catch (e) {
    error = e
  }
  assert.ok(error, 'resolveFormat should throw for "auto"')
  spark.dispose()
  device.destroy()
})

// The source is a texture that the caller renders into and reuses for every face.
for (const options of [{ format: "rgb" }, { format: "rgb", srgb: true, mips: true }]) {
  test(`Spark: outputLayer encodes a reused GPUTexture source into cube faces (mips: ${!!options.mips})`, async () => {
    const device = await createDevice()
    const images = await Promise.all(Array.from({ length: 6 }, (_, i) => makeNoiseImage(64, 64, i + 1)))

    await expectNoValidationErrors(device, async () => {
      const spark = await Spark.create(device, { cacheTempResources: true })
      const refs = []
      for (const image of images) refs.push(await spark.encodeTexture(image, options))

      const cube = device.createTexture({
        size: [64, 64, 6],
        mipLevelCount: refs[0].mipLevelCount,
        format: refs[0].format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        textureBindingViewDimension: "cube"
      })
      const source = device.createTexture({
        size: [64, 64],
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
      })

      for (let face = 0; face < 6; face++) {
        device.queue.copyExternalImageToTexture({ source: images[face] }, { texture: source }, [64, 64])
        await spark.encodeTexture(source, { ...options, outputTexture: cube, outputLayer: face })
      }

      for (let face = 0; face < 6; face++) {
        for (let level = 0; level < cube.mipLevelCount; level++) {
          const size = Math.max(1, 64 >> level)
          const actual = await readTexture(device, cube, size, size, level, face)
          const expected = await readTexture(device, refs[face], size, size, level)
          const diff = firstDifference(actual, expected)
          assert.ok(!diff, `face ${face} level ${level}: ${diff}`)
        }
      }

      for (const texture of [...refs, cube, source]) texture.destroy()
      spark.dispose()
    })
    device.destroy()
  })
}

for (const mipmapFilter of [undefined, "box", "sharp"]) {
  test(`Spark: mipmaps of non power of two images use an exact box filter (${mipmapFilter ?? "default"})`, async () => {
    const device = await createDevice()
    const spark = await Spark.create(device)

    await expectNoValidationErrors(device, async () => {
      // A white column and a white row on black. The levels are 60x28, 30x14, 15x7, 7x3, 3x1.
      const width = 60
      const height = 28
      const pixel = (x, y) => (x === 21 || y === 9 ? 255 : 0)
      const image = await makePixelImage(width, height, (x, y) => [pixel(x, y), pixel(x, y), pixel(x, y), 255])
      let reference = Float64Array.from({ length: width * height }, (_, i) => pixel(i % width, Math.floor(i / width)) / 255)

      const texture = await spark.encodeTexture(image, { format: "rgb", generateMipmaps: true, mipmapFilter })
      assert.equal(texture.mipLevelCount, 5)

      let w = width
      let h = height
      for (let level = 1; level < texture.mipLevelCount; level++) {
        reference = boxNextLevel(reference, w, h)
        w = Math.floor(w / 2)
        h = Math.floor(h / 2)
        const pixels = await readTexture(device, texture, w, h, level)
        for (let i = 0; i < w * h; i++) {
          const expected = Math.round(reference[i] * 255)
          assert.ok(
            Math.abs(pixels[i * 4] - expected) <= 10,
            `level ${level} texel (${i % w}, ${Math.floor(i / w)}) is ${pixels[i * 4]}, expected ${expected}`
          )
        }
      }
      texture.destroy()
      spark.dispose()
    })
    device.destroy()
  })
}

test("Spark: mipmaps of non power of two sRGB images with alpha are filtered in linear space", async () => {
  const device = await createDevice()
  const spark = await Spark.create(device)

  await expectNoValidationErrors(device, async () => {
    // Opaque black and white stripes: the average in linear space is 128 (188 when encoded as sRGB). readTexture returns the decoded, linear values: averaging the encoded values would give 55. The levels are 36x20, 18x10, 9x5, 4x2.
    const image = await makePixelImage(36, 20, x => (x & 1 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
    const texture = await spark.encodeTexture(image, { format: "rgba", srgb: true, generateMipmaps: true })
    assert.equal(texture.mipLevelCount, 4)
    // Level 1 averages one black and one white column in every texel.
    const pixels = await readTexture(device, texture, 18, 10, 1)
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 18; x++) {
        assertColor(pixelAt(pixels, 18, x, y), [128, 128, 128], `level 1 texel (${x}, ${y})`, 10)
      }
    }
    // Level 2 is 9x5, every texel covers 2 columns or 2 rows, partially: just check it is not dark.
    const level2 = await readTexture(device, texture, 9, 5, 2)
    for (let i = 0; i < 9 * 5; i++) assert.ok(level2[i * 4] > 90, `level 2 texel ${i} is ${level2[i * 4]}`)
    texture.destroy()
    spark.dispose()
  })
  device.destroy()
})

// A bright column at the left edge: the sharp filter reads one texel past it, which is the edge texel when clamping or
// mirroring, and the opposite (dark) edge when repeating. Expected level 1 values at the left edge: 0.5 * 255 for clamp
// and mirror, and 0.625 * 255 for repeat.
for (const [wrap, expected] of [
  [undefined, 128],
  ["clamp", 128],
  ["mirror", 128],
  ["repeat", 159]
]) {
  test(`Spark: the sharp mipmap filter honors the wrap mode (${wrap ?? "default"})`, async () => {
    const device = await createDevice()
    const spark = await Spark.create(device)

    await expectNoValidationErrors(device, async () => {
      const image = await makePixelImage(16, 16, x => (x === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
      const texture = await spark.encodeTexture(image, { format: "rgb", generateMipmaps: true, wrap })
      const pixels = await readTexture(device, texture, 8, 8, 1)
      for (let y = 0; y < 8; y++) {
        const value = pixels[y * 8 * 4]
        assert.ok(Math.abs(value - expected) <= 12, `level 1 texel (0, ${y}) is ${value}, expected ${expected}`)
      }
      texture.destroy()
      spark.dispose()
    })
    device.destroy()
  })
}
