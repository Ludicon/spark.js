import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { SparkGL } from "../../src/index.js"
import { registerSparkLoader } from "../../src/three-gltf.js"
import { SparkExternalTexture } from "../../src/three.js"
import { test, assert, skip, makeTestImage } from "../harness.js"
import { trackGL } from "../gl-tracker.js"

// A stand-in for an encode result that counts how many times it is destroyed.
function fakeResult() {
  const result = { texture: {}, destroyed: 0, destroy: () => result.destroyed++ }
  return result
}

test("SparkGL: the result destroy() deletes the texture", async () => {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  const tracker = trackGL(gl)
  const spark = SparkGL.create(tracker.gl)
  const format = spark.getSupportedFormats()[0]

  const result = await spark.encodeTexture(await makeTestImage(), { format, generateMipmaps: true })
  assert.equal(tracker.live.size > 0, true)
  assert.ok(tracker.gl.isTexture(result.texture), "the encode produced no texture")

  result.destroy()
  assert.ok(!tracker.gl.isTexture(result.texture), "the texture was not deleted")
  result.destroy() // Deleting twice is harmless.

  await spark.dispose()
  assert.equal(tracker.live.size, 0, `leaked GL resources: ${tracker.describe()}`)
})

test("SparkExternalTexture: wraps the texture of a SparkGL result and a GPUTexture result", () => {
  const gl = fakeResult()
  assert.equal(new SparkExternalTexture(gl).sourceTexture, gl.texture)

  // Spark returns the GPUTexture itself, which has no .texture property.
  const gpu = { destroy() {} }
  assert.equal(new SparkExternalTexture(gpu).sourceTexture, gpu)
})

test("SparkExternalTexture: dispose destroys the texture", () => {
  const result = fakeResult()
  const texture = new SparkExternalTexture(result)
  texture.dispose()
  assert.equal(result.destroyed, 1)
  assert.equal(texture.result, null)

  texture.dispose() // Disposing again does nothing.
  assert.equal(result.destroyed, 1)
})

test("SparkExternalTexture: clones share the texture, which is destroyed with the last one", () => {
  const result = fakeResult()
  const texture = new SparkExternalTexture(result)
  const clone1 = texture.clone()
  const clone2 = clone1.clone()
  assert.ok(clone2 instanceof SparkExternalTexture)
  assert.equal(clone2.sourceTexture, result.texture)

  const disposed = []
  for (const [name, t] of [
    ["texture", texture],
    ["clone1", clone1],
    ["clone2", clone2]
  ]) {
    t.addEventListener("dispose", () => disposed.push(name))
  }

  texture.dispose()
  clone2.dispose()
  assert.equal(result.destroyed, 0, "destroyed while a clone is alive")
  texture.dispose() // A second dispose of the same texture must not release another reference.
  assert.equal(result.destroyed, 0, "disposing a texture twice released two references")

  clone1.dispose()
  assert.equal(result.destroyed, 1)
  // three.js is only told about the texture that releases the GPU texture.
  assert.equal(disposed.join(","), "clone1")
})

test("SparkExternalTexture: separate results are independent", () => {
  const a = fakeResult()
  const b = fakeResult()
  const textureA = new SparkExternalTexture(a)
  const textureB = new SparkExternalTexture(b)
  textureA.clone()
  textureA.dispose()
  assert.equal(a.destroyed, 0)
  assert.equal(b.destroyed, 0)
  textureB.dispose()
  assert.equal(b.destroyed, 1)
})

test("SparkExternalTexture: copying from an ordinary texture does not own anything", () => {
  const texture = new SparkExternalTexture()
  assert.equal(texture.result, null)
  texture.dispose() // Nothing to release.
})

test("glTF plugin: the textures have the wrap mode of their sampler", async () => {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  const spark = SparkGL.create(gl)

  const canvas = new OffscreenCanvas(16, 16)
  canvas.getContext("2d").fillRect(0, 0, 16, 16)
  const blob = await canvas.convertToBlob()
  const uri = await new Promise(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.readAsDataURL(blob)
  })

  // One image per texture, since textures that share an image share the GPU texture.
  const samplers = [{ wrapS: 33071, wrapT: 33071 }, { wrapS: 33648, wrapT: 10497 }, {}]
  const textures = [{ source: 0, sampler: 0 }, { source: 1, sampler: 1 }, { source: 2, sampler: 2 }, { source: 3 }]
  const expected = [
    [gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE],
    [gl.MIRRORED_REPEAT, gl.MIRRORED_REPEAT],
    [gl.REPEAT, gl.REPEAT],
    [gl.REPEAT, gl.REPEAT]
  ]
  const json = {
    asset: { version: "2.0" },
    images: textures.map(() => ({ uri })),
    samplers,
    textures,
    materials: textures.map((_, index) => ({ pbrMetallicRoughness: { baseColorTexture: { index } } }))
  }

  const loader = new GLTFLoader()
  registerSparkLoader(loader, spark)

  // Sampler 1 has different wrapS and wrapT modes, which is reported once, however many models are loaded.
  const warnings = []
  const warn = console.warn
  console.warn = message => warnings.push(message)
  // The model has no meshes, so the textures are only loaded when they are requested.
  const load = async () => {
    const gltf = await loader.parseAsync(JSON.stringify(json), "")
    return Promise.all(textures.map((_, i) => gltf.parser.getDependency("texture", i)))
  }
  let loaded
  try {
    loaded = await load()
    for (const texture of await load()) texture.dispose()
  } finally {
    console.warn = warn
  }
  assert.equal(warnings.filter(message => message.includes("wrapT")).length, 1, warnings.join("\n"))

  for (let i = 0; i < textures.length; i++) {
    const texture = loaded[i]
    assert.ok(texture.isExternalTexture, `texture ${i} was not encoded with Spark`)
    gl.bindTexture(gl.TEXTURE_2D, texture.sourceTexture)
    const actual = [gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S), gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T)]
    assert.equal(actual.join(), expected[i].join(), `wrap modes of texture ${i}`)
    texture.dispose()
  }

  await spark.dispose()
})

// A failed encode falls back to THREE.TextureLoader, so check that the textures come from Spark.
test("glTF plugin: compress false makes uncompressed textures", async () => {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  const spark = SparkGL.create(gl)

  // Distinct images, GLTFLoader shares the texture of images with the same URI.
  const canvas = new OffscreenCanvas(16, 16)
  const images = ["red", "blue"].map(color => {
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 16, 16)
    return canvas.transferToImageBitmap()
  })
  const uris = await Promise.all(
    images.map(async image => {
      const copy = new OffscreenCanvas(16, 16)
      copy.getContext("2d").drawImage(image, 0, 0)
      const blob = await copy.convertToBlob()
      return new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.readAsDataURL(blob)
      })
    })
  )
  const json = {
    asset: { version: "2.0" },
    images: uris.map(uri => ({ uri })),
    textures: [{ source: 0 }, { source: 1 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, occlusionTexture: { index: 1 } }]
  }

  const loader = new GLTFLoader()
  registerSparkLoader(loader, spark, { compress: false })
  const gltf = await loader.parseAsync(JSON.stringify(json), "")
  const textures = await Promise.all([0, 1].map(i => gltf.parser.getDependency("texture", i)))

  for (const [i, internalFormat] of [gl.SRGB8_ALPHA8, gl.R8].entries()) {
    assert.ok(textures[i].isExternalTexture, `texture ${i} was not loaded by Spark`)
    assert.equal(textures[i].result.format, internalFormat, `format of texture ${i}`)
    textures[i].dispose()
  }
  await spark.dispose()
})
