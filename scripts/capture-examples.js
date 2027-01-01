// Captures a thumbnail of every example listed in examples/index.html, and reports the examples that are broken.
//
// Usage: npm run thumbnails [-- [--only name,name] [--no-write] [--url http://localhost:5173/examples]]
//
// By default the examples are served from a temporary server, on a random port. Use --url to capture the
// examples of a server that is already running, for example the one of `npm run dev`. Some examples need that:
// the origin of the page is checked by services that have restricted access tokens, like the Cesium Ion token
// of the 3D tiles example, which only accepts the origins that were added to its allowed URLs.
//
// The examples are loaded in Chrome with the real GPU (like the tests, headless Chrome uses it when the
// installed browser is available), left to run for a moment, and captured to examples/thumbnails/<name>.webp.
// The thumbnails are committed so that the deployed examples do not depend on a GPU being available in CI.
//
// An example is reported as broken, and the script exits with an error, when it logs an error, throws, fails to
// load a resource, renders a blank image or leaks textures. Leaks are found by tracking the WebGL and WebGPU
// textures that Spark creates (see texture-tracker.js). Examples that define window.sparkTeardown, a function that
// releases everything that the example created, get it called after the capture, and no texture that Spark created
// can be left alive. Examples that are in the folder but not listed in the index, or
// listed in the index but without a page, are reported too.
//
// The links of examples/index.html can have attributes that control the capture:
//   data-capture-delay="ms"  How long to wait after the page loads. Default: 2000.
//   data-capture="skip"      Do not capture the example.
//   data-capture-animated    The image depends on the time, so do not expect the variants to look the same.
//   data-capture-interact="ms"  Orbit and zoom the camera with the mouse for this long, after the screenshot. Examples
//                            that stream resources, like the 3D tiles one, create and release textures meanwhile.
//   data-capture-requires="VITE_X"  Skip the example, with a warning, unless the environment variable is set,
//                            either in the environment or in the .env file at the root of the repository.

import { createServer, loadEnv } from "vite"
import { chromium } from "playwright"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const examplesDir = resolve(root, "examples")
const outputDir = resolve(examplesDir, "thumbnails")

const VIEWPORT = { width: 1280, height: 800 }
const THUMBNAIL = { width: 480, height: 300, quality: 0.85 }
const DEFAULT_DELAY = 2000
const LOAD_TIMEOUT = 30_000
const PARITY_THRESHOLD = 12

const args = process.argv.slice(2)
const write = !args.includes("--no-write")
const urlArg = args.indexOf("--url")
const existingUrl = urlArg >= 0 ? args[urlArg + 1].replace(/\/$/, "") : null
const onlyArg = args.indexOf("--only")
const only = onlyArg >= 0 ? new Set(args[onlyArg + 1].split(",")) : null

// The examples are the links to local pages of the index. An example can be linked more than once, and the
// capture attributes of any of its links apply.
function readIndex() {
  const html = readFileSync(resolve(examplesDir, "index.html"), "utf8")
  const examples = new Map()
  for (const match of html.matchAll(/<a\s+([^>]*href="([\w-]+)\.html"[^>]*)>/g)) {
    const [, attributes, name] = match
    const attribute = key => attributes.match(new RegExp(`${key}="([^"]*)"`))?.[1]
    const example = examples.get(name) ?? { name, skip: false, animated: false, requires: undefined, delay: DEFAULT_DELAY, interact: 0 }
    example.animated ||= /\bdata-capture-animated\b/.test(attributes)
    example.skip ||= attribute("data-capture") === "skip"
    example.requires ??= attribute("data-capture-requires")
    if (attribute("data-capture-delay")) example.delay = Number(attribute("data-capture-delay"))
    if (attribute("data-capture-interact")) example.interact = Number(attribute("data-capture-interact"))
    examples.set(name, example)
  }
  return [...examples.values()]
}

function checkIndex(examples) {
  const problems = []
  const listed = new Set(examples.map(e => e.name))
  for (const e of examples) {
    if (!existsSync(resolve(examplesDir, `${e.name}.html`))) problems.push(`${e.name}: listed in the index, but there is no page`)
  }
  for (const file of readdirSync(examplesDir)) {
    const name = file.replace(/\.html$/, "")
    if (file.endsWith(".html") && name !== "index" && !listed.has(name)) problems.push(`${name}: not listed in the index`)
  }
  return problems
}

// Scales the screenshot down and encodes it, in a page of the browser so that no image library is needed.
// Returns the encoded bytes and how much the colors of the image vary.
async function makeThumbnail(helper, png) {
  const result = await helper.evaluate(
    async ({ base64, width, height, quality }) => {
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
      const canvas = new OffscreenCanvas(width, height)
      const ctx = canvas.getContext("2d")
      ctx.imageSmoothingQuality = "high"
      ctx.drawImage(bitmap, 0, 0, width, height)

      // A page that did not draw anything is a flat color.
      const { data } = ctx.getImageData(0, 0, width, height)
      let sum = 0
      let sumSquares = 0
      for (let i = 0; i < data.length; i += 4) {
        const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
        sum += l
        sumSquares += l * l
      }
      const n = data.length / 4
      const deviation = Math.sqrt(Math.max(0, sumSquares / n - (sum / n) ** 2))

      const blob = await canvas.convertToBlob({ type: "image/webp", quality })
      const encoded = new Uint8Array(await blob.arrayBuffer())
      let binary = ""
      for (let i = 0; i < encoded.length; i += 0x8000) binary += String.fromCharCode(...encoded.subarray(i, i + 0x8000))
      return { base64: btoa(binary), deviation }
    },
    { base64: png.toString("base64"), ...THUMBNAIL }
  )
  return { webp: Buffer.from(result.base64, "base64"), deviation: result.deviation }
}

// The mean difference between two thumbnails, from 0 to 255.
async function compareThumbnails(helper, a, b) {
  return helper.evaluate(
    async ({ a, b, width, height }) => {
      const pixels = async base64 => {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }))
        const ctx = new OffscreenCanvas(width, height).getContext("2d")
        ctx.drawImage(bitmap, 0, 0)
        return ctx.getImageData(0, 0, width, height).data
      }
      const [pa, pb] = [await pixels(a), await pixels(b)]
      let sum = 0
      for (let i = 0; i < pa.length; i += 4) sum += Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2])
      return sum / (pa.length / 4) / 3
    },
    { a: a.toString("base64"), b: b.toString("base64"), ...THUMBNAIL }
  )
}

// Drags and zooms with the mouse, to move the camera of examples that have orbit controls.
async function interact(page, duration) {
  const { width, height } = VIEWPORT
  const end = Date.now() + duration
  for (let i = 0; Date.now() < end; i++) {
    await page.mouse.move(width / 2, height / 2)
    await page.mouse.down()
    for (let step = 1; step <= 20; step++) {
      const angle = (i * 20 + step) * 0.15
      await page.mouse.move(width / 2 + 200 * Math.cos(angle), height / 2 + 100 * Math.sin(angle))
      await page.waitForTimeout(30)
    }
    await page.mouse.up()
    await page.mouse.wheel(0, i % 2 ? 400 : -400)
    await page.waitForTimeout(200)
  }
}

async function capture(browser, helper, baseUrl, example) {
  const problems = []
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, ignoreHTTPSErrors: true })
  const page = await context.newPage()
  await page.addInitScript({ path: resolve(root, "scripts/texture-tracker.js") })

  const isFavicon = url => url.endsWith("/favicon.ico")
  // The query of a URL can have access tokens, and they should not end up in logs.
  const redact = url => url.replace(/\?.*$/, "?...")
  page.on("pageerror", err => problems.push(`uncaught error: ${err.message}`))
  page.on("console", msg => {
    if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource")) problems.push(`console error: ${msg.text()}`)
  })
  page.on("requestfailed", request => {
    if (!isFavicon(request.url())) problems.push(`request failed: ${redact(request.url())} (${request.failure()?.errorText})`)
  })
  page.on("response", response => {
    if (response.status() >= 400 && !isFavicon(response.url())) problems.push(`${response.status()} ${redact(response.url())}`)
  })

  let thumbnail = null
  try {
    await page.goto(`${baseUrl}/${example.name}.html`, { waitUntil: "load", timeout: LOAD_TIMEOUT })
    // Examples load assets and compile shaders after the page loads.
    await page.waitForLoadState("networkidle", { timeout: LOAD_TIMEOUT }).catch(() => {})
    await page.waitForTimeout(example.delay)

    // Leave the attribution link out of the thumbnails.
    await page.evaluate(() => document.querySelectorAll('a[href="https://ludicon.com/sparkjs/"]').forEach(link => link.remove()))
    const png = await page.screenshot({ type: "png" })
    const { webp, deviation } = await makeThumbnail(helper, png)
    thumbnail = webp
    if (deviation < 2) problems.push("the page is blank")

    // The camera moves after the screenshot, so that the thumbnail shows the initial view.
    if (example.interact) await interact(page, example.interact)

    // Examples that create GPU resources release them in window.sparkTeardown. Nothing should be left after that.
    if (await page.evaluate(() => typeof window.sparkTeardown === "function")) {
      await page.evaluate(() => window.sparkTeardown())
      await page.waitForTimeout(500)
      const { live, sites } = await page.evaluate(() => window.__textures.report())
      for (const api of ["webgl", "webgpu"]) {
        if (live[api] === 0) continue
        problems.push(`${live[api]} ${api} texture${live[api] == 1 ? " is" : "s are"} not released by sparkTeardown`)
        for (const site of sites.filter(s => s.api === api).slice(0, 3)) {
          problems.push(`  ${site.n} created at:\n${site.stack.map(line => `      ${line}`).join("\n")}`)
        }
      }
    }
  } catch (err) {
    problems.push(`capture failed: ${err.message}`)
  } finally {
    await context.close()
  }
  return { thumbnail, problems: [...new Set(problems)] }
}

const env = { ...loadEnv("development", root, "VITE_"), ...process.env }
const examples = readIndex()
const indexProblems = checkIndex(examples)

let server = null
let baseUrl = existingUrl
if (!existingUrl) {
  // The examples are served with their own configuration, at the root of the server.
  process.env.BASE_PATH = "/"
  server = await createServer({ configFile: resolve(root, "vite.config.examples.js"), logLevel: "error", server: { port: 0 } })
  await server.listen()
  // The protocol depends on the plugins of the config, and with port 0 the resolved URLs do not have the actual port.
  const { protocol } = new URL(server.resolvedUrls.local[0])
  baseUrl = `${protocol}//localhost:${server.httpServer.address().port}`
}

const launchOptions = {
  args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--enable-features=Vulkan", "--autoplay-policy=no-user-gesture-required"]
}
let browser = await chromium.launch({ ...launchOptions, channel: "chrome" }).catch(() => null)
if (!browser) {
  console.warn("Chrome is not installed, using the bundled Chromium. Compressed formats may not render correctly.")
  browser = await chromium.launch(launchOptions)
}
const helper = await browser.newPage()

if (write) mkdirSync(outputDir, { recursive: true })

const failures = indexProblems.map(p => ({ name: "index", problems: [p] }))
let captured = 0
const thumbnails = new Map()
try {
  for (const example of examples) {
    if (only && !only.has(example.name)) continue
    if (example.requires && !env[example.requires]) {
      console.log(`  skipped  ${example.name} (${example.requires} is not set)`)
      continue
    }
    if (example.skip) {
      console.log(`  skipped  ${example.name}`)
      continue
    }

    const { thumbnail, problems } = await capture(browser, helper, baseUrl, example)
    if (thumbnail) thumbnails.set(example.name, thumbnail)
    // Do not replace a good thumbnail with the image of a broken example.
    if (thumbnail && write && problems.length === 0) {
      writeFileSync(resolve(outputDir, `${example.name}.webp`), thumbnail)
      captured++
    }
    console.log(`${problems.length ? "  BROKEN " : "  ok     "} ${example.name}${thumbnail ? ` (${Math.round(thumbnail.length / 1024)} KB)` : ""}`)
    for (const problem of problems) console.log(`           ${problem}`)
    if (problems.length) failures.push({ name: example.name, problems })
  }

  // The WebGPU and WebGL variants of an example are meant to look the same. The index shows only one of them,
  // so list how much they differ to spot a variant that is off.
  for (const [name, thumbnail] of thumbnails) {
    const other = thumbnails.get(`${name}-gl`)
    if (!other) continue
    const difference = await compareThumbnails(helper, thumbnail, other)
    const differs = difference > PARITY_THRESHOLD && !examples.find(e => e.name === name)?.animated
    console.log(`  ${differs ? "DIFFERS " : "same    "} ${name} and ${name}-gl: mean difference ${difference.toFixed(1)}/255`)
  }
} finally {
  await browser.close()
  await server?.close()
}

for (const { name, problems } of failures.filter(f => f.name === "index")) console.log(`  ${name}: ${problems[0]}`)
console.log(`\n${captured} thumbnails written, ${failures.length} problem${failures.length == 1 ? "" : "s"}.`)
process.exit(failures.length ? 1 : 0)
