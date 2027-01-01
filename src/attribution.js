// The "Powered by spark.js" badge that the spark.js EULA asks products to display.

const URL = "https://ludicon.com/sparkjs/"
const TEXT = "Powered by spark.js ⚡️"
const COMPACT_TEXT = "⚡️"

// Below this size the badge only shows the emoji.
const COMPACT_WIDTH = 480
const COMPACT_HEIGHT = 320

const badges = new Map() // One per container.
let automaticBadge = null // The one that the encoders display by default.

/**
 * Display a "Powered by spark.js" link in a corner of the page, or of a container. In small windows
 * only the ⚡️ is shown. Calling it again for the same container returns the existing badge.
 *
 * `Spark.create` and `SparkGL.create` show it by default. Calling this function replaces that badge,
 * so that it can be moved somewhere else.
 *
 * @param {Object} [options]
 * @param {HTMLElement} [options.container=document.body] Element to place the badge in. It has to be
 *   positioned (for example `position: relative`), unless it is the body.
 * @param {"top-left"|"top-right"|"bottom-left"|"bottom-right"} [options.corner="bottom-right"]
 * @returns {{element: HTMLAnchorElement, remove: () => void}}
 */
export function showAttribution({ container = document.body, corner = "bottom-right" } = {}) {
  automaticBadge?.remove()
  automaticBadge = null

  const existing = badges.get(container)
  if (existing) return existing

  const [vertical, horizontal] = corner.split("-")
  const isPage = container === document.body

  const element = document.createElement("a")
  element.href = URL
  element.target = "_blank"
  element.rel = "noopener"
  element.title = TEXT
  element.setAttribute("aria-label", TEXT)
  // Set through the CSSOM, which content security policies allow, unlike style attributes and elements.
  Object.assign(element.style, {
    position: isPage ? "fixed" : "absolute",
    [vertical]: "8px",
    [horizontal]: "8px",
    zIndex: "2147483647",
    padding: "4px 8px",
    borderRadius: "4px",
    background: "rgba(0, 0, 0, 0.6)",
    color: "#fff",
    font: "12px/1.4 system-ui, sans-serif",
    textDecoration: "none",
    whiteSpace: "nowrap"
  })

  const update = () => {
    const width = isPage ? window.innerWidth : container.clientWidth
    const height = isPage ? window.innerHeight : container.clientHeight
    element.textContent = width < COMPACT_WIDTH || height < COMPACT_HEIGHT ? COMPACT_TEXT : TEXT
  }
  update()

  let observer
  if (isPage) {
    window.addEventListener("resize", update)
  } else {
    observer = new ResizeObserver(update)
    observer.observe(container)
  }
  container.appendChild(element)

  const badge = {
    element,
    remove() {
      window.removeEventListener("resize", update)
      observer?.disconnect()
      element.remove()
      badges.delete(container)
    }
  }
  badges.set(container, badge)
  return badge
}

/** Display the badge in the page, unless there is one already. Does nothing outside of a document, as in a worker. */
export function showDefaultAttribution() {
  if (typeof document === "undefined") return

  const show = () => {
    if (badges.size === 0) automaticBadge = showAttribution()
  }
  if (document.body) show()
  else document.addEventListener("DOMContentLoaded", show, { once: true })
}
