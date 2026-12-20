import * as THREE from "three"

// three.js does not manage the lifetime of the resources behind an ExternalTexture:
//
// - The WebGL renderer never deletes the WebGLTexture, not even when the texture is disposed.
// - The WebGPU renderer destroys the GPUTexture when the texture is disposed, but only if the
//   texture was rendered at least once.
// - Clones (and the GLTFLoader clones textures that use different samplers) share the same
//   resource and are not reference counted, so disposing one of them breaks the others.
//
// SparkExternalTexture fixes that. It owns a reference to the result of encodeTexture, and the
// resource is destroyed when the last texture that references it is disposed.

// Number of live SparkExternalTexture objects that reference each encode result.
const refCounts = new WeakMap()

/**
 * An ExternalTexture that wraps the result of `Spark.encodeTexture` or `SparkGL.encodeTexture`, and
 * destroys the GPU texture when it is disposed. Clones share the GPU texture, which is destroyed
 * when the last of them is disposed.
 *
 * The 'dispose' event of a texture that shares its GPU texture with others is only dispatched by
 * the last one, which is when three.js releases its own resources for it.
 */
export class SparkExternalTexture extends THREE.ExternalTexture {
  #released = false // Set once the texture has given up its reference.

  /**
   * @param {GPUTexture|object|null} [result] The value returned by `encodeTexture`: a GPUTexture
   *   for Spark, or an object with a `texture` and a `destroy` method for SparkGL.
   */
  constructor(result = null) {
    // The WebGL texture is a property of the result, the GPUTexture is the result itself.
    super(result ? (result.texture ?? result) : null)
    this.result = result
    this.#retain()
  }

  copy(source) {
    super.copy(source)
    this.result = source.result ?? null
    this.#retain()
    return this
  }

  dispose() {
    const result = this.result
    if (result) {
      // Disposing a texture twice must not release two references.
      this.#released = true
      this.result = null

      const count = refCounts.get(result) - 1
      if (count > 0) {
        refCounts.set(result, count)
        return
      }
      refCounts.delete(result)
    } else if (this.#released) {
      return
    }

    super.dispose()

    // The WebGPU renderer destroys the GPUTexture too, but only if the texture was ever rendered.
    // Both GPUTexture.destroy() and SparkGL's destroy() can be called more than once.
    result?.destroy()
  }

  #retain() {
    if (this.result) refCounts.set(this.result, (refCounts.get(this.result) ?? 0) + 1)
  }
}
