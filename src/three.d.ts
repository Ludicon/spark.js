// Type definitions for @ludicon/spark.js/three
// Project: https://github.com/ludicon/spark.js

import type { ExternalTexture } from "three"
import type { SparkGLTextureResult } from "@ludicon/spark.js"

/**
 * An ExternalTexture that wraps the result of `Spark.encodeTexture` or `SparkGL.encodeTexture` and
 * destroys the GPU texture when it is disposed.
 *
 * three.js does not manage the resources behind an ExternalTexture: the WebGL renderer never
 * deletes them, and the WebGPU renderer destroys the texture of every clone that is disposed.
 * Clones of a SparkExternalTexture (the GLTFLoader makes them) share the GPU texture, which is
 * only destroyed when the last of them is disposed.
 */
export class SparkExternalTexture extends ExternalTexture {
  /**
   * @param result The value returned by `encodeTexture`: a `GPUTexture` for Spark, or the result
   *   object for SparkGL.
   */
  constructor(result?: GPUTexture | SparkGLTextureResult | null)

  /**
   * The encode result that this texture holds a reference to. `null` once the texture is disposed.
   */
  result: GPUTexture | SparkGLTextureResult | null

  copy(source: ExternalTexture): this
  dispose(): void
}
