// Injected into every page by capture-examples.js, before any script of the page runs. It records the
// WebGL and WebGPU textures that the page creates until they are deleted or destroyed, so that the script
// can check that an example does not leak them. window.__textures.report() returns the live textures.
;(() => {
  const live = new Map() // texture -> { api, stack }
  const created = { webgl: 0, webgpu: 0 }

  // Textures that three.js creates for itself, like the default textures of the WebGL renderer, are not
  // released by the application, so only the textures that Spark creates are reported.
  const isSpark = stack => /\/(spark|spark-gl)\.js[:?]|spark\.esm\.js/.test(stack)

  const callSite = stack =>
    stack
      .split("\n")
      .slice(3, 8) // Skip the error line and the tracker.
      .map(line =>
        line
          .trim()
          .replace(/^at /, "")
          .replace(/\?[^):]*/g, "")
          .replace(/\(?https?:\/\/[^/]+\/(@fs)?/, "(")
          .replace(/\/Users\/[^)]*\//, "")
      )

  const track = (texture, api) => {
    if (!texture) return
    created[api]++
    const stack = new Error().stack ?? ""
    live.set(texture, { api, spark: isSpark(stack), stack: callSite(stack) })
  }

  for (const Context of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!Context) continue
    const createTexture = Context.prototype.createTexture
    const deleteTexture = Context.prototype.deleteTexture
    Context.prototype.createTexture = function () {
      const texture = createTexture.call(this)
      track(texture, "webgl")
      return texture
    }
    Context.prototype.deleteTexture = function (texture) {
      live.delete(texture)
      return deleteTexture.call(this, texture)
    }
  }

  if (window.GPUDevice) {
    const createTexture = GPUDevice.prototype.createTexture
    GPUDevice.prototype.createTexture = function (descriptor) {
      const texture = createTexture.call(this, descriptor)
      track(texture, "webgpu")
      return texture
    }
    const destroy = GPUTexture.prototype.destroy
    GPUTexture.prototype.destroy = function () {
      live.delete(this)
      return destroy.call(this)
    }
  }

  window.__textures = {
    // The number of live textures that Spark created, and of all the textures created so far, per API, and
    // the call sites of the live ones, grouped and sorted by how many textures each one created.
    report() {
      const count = { webgl: 0, webgpu: 0 }
      const sites = new Map()
      for (const { api, spark, stack } of live.values()) {
        if (!spark) continue
        count[api]++
        const key = `${api}\n${stack.join("\n")}`
        sites.set(key, (sites.get(key) ?? 0) + 1)
      }
      return {
        live: count,
        created: { ...created },
        sites: [...sites].map(([key, n]) => ({ n, api: key.split("\n")[0], stack: key.split("\n").slice(1) })).sort((a, b) => b.n - a.n)
      }
    }
  }
})()
