import { SparkGL } from "../../src/index.js"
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
