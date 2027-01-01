import { SparkGL, showAttribution } from "../../src/index.js"
import { test, assert, skip } from "../harness.js"

const nextFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

test("showAttribution: links to the spark.js page and is compact in small containers", async () => {
  const container = document.createElement("div")
  Object.assign(container.style, { position: "relative", width: "800px", height: "600px" })
  document.body.appendChild(container)

  const badge = showAttribution({ container })
  assert.equal(showAttribution({ container }), badge, "a second badge was created")
  assert.equal(container.children.length, 1)
  assert.equal(badge.element.href, "https://ludicon.com/sparkjs/")
  assert.equal(badge.element.textContent, "Powered by spark.js ⚡️")

  container.style.width = "200px"
  await nextFrames()
  assert.equal(badge.element.textContent, "⚡️")

  badge.remove()
  assert.equal(container.children.length, 0)
  container.remove()
})

test("SparkGL.create: shows one badge by default, which showAttribution replaces", async () => {
  const gl = new OffscreenCanvas(4, 4).getContext("webgl2")
  if (!gl) skip("WebGL2 not available")
  const count = () => document.querySelectorAll('a[href="https://ludicon.com/sparkjs/"]').length
  showAttribution().remove() // Remove the ones of earlier tests.

  const hidden = SparkGL.create(gl, { attribution: false })
  assert.equal(count(), 0, "a badge was shown with attribution: false")

  const first = SparkGL.create(gl)
  const second = SparkGL.create(gl)
  assert.equal(count(), 1)

  const container = document.createElement("div")
  document.body.appendChild(container)
  const badge = showAttribution({ container })
  assert.equal(count(), 1, "the default badge was not replaced")
  const third = SparkGL.create(gl)
  assert.equal(count(), 1, "a default badge was added next to a custom one")

  badge.remove()
  container.remove()
  for (const spark of [hidden, first, second, third]) await spark.dispose()
})
