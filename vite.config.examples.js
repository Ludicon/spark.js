import { defineConfig } from "vite"
import { resolve } from "path"
import { copyFileSync, mkdirSync, readdirSync } from "fs"
import basicSsl from "@vitejs/plugin-basic-ssl"

// Plugin to copy assets directory
const copyAssetsPlugin = () => ({
  name: "copy-assets",
  closeBundle() {
    const srcDir = resolve(__dirname, "examples/assets")
    const destDir = resolve(__dirname, "dist-examples/assets")

    const copyDir = (src, dest) => {
      mkdirSync(dest, { recursive: true })
      const entries = readdirSync(src, { withFileTypes: true })

      for (const entry of entries) {
        const srcPath = resolve(src, entry.name)
        const destPath = resolve(dest, entry.name)

        if (entry.isDirectory()) {
          copyDir(srcPath, destPath)
        } else {
          copyFileSync(srcPath, destPath)
        }
      }
    }

    copyDir(srcDir, destDir)
  }
})

export default defineConfig({
  plugins: [basicSsl(), copyAssetsPlugin()],
  base: process.env.BASE_PATH || "/spark.js/",
  root: "examples",
  // The .env file is at the root of the repository, not in the examples folder.
  envDir: __dirname,
  publicDir: resolve(__dirname, "examples/libs"),
  resolve: {
    alias: {
      "@ludicon/spark.js/three": resolve(__dirname, "src/three.js"),
      "@ludicon/spark.js/three-gltf": resolve(__dirname, "src/three-gltf.js"),
      "@ludicon/spark.js": resolve(__dirname, "src/index.js")
    }
  },
  build: {
    outDir: "../dist-examples",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "examples/index.html"),
        basic: resolve(__dirname, "examples/basic.html"),
        "basic-gl": resolve(__dirname, "examples/basic-gl.html"),
        mipmaps: resolve(__dirname, "examples/mipmaps.html"),
        "mipmaps-gl": resolve(__dirname, "examples/mipmaps-gl.html"),
        "custom-mipmaps": resolve(__dirname, "examples/custom-mipmaps.html"),
        "custom-mipmaps-gl": resolve(__dirname, "examples/custom-mipmaps-gl.html"),
        svg: resolve(__dirname, "examples/svg.html"),
        "svg-gl": resolve(__dirname, "examples/svg-gl.html"),
        canvas: resolve(__dirname, "examples/canvas.html"),
        "canvas-gl": resolve(__dirname, "examples/canvas-gl.html"),
        video: resolve(__dirname, "examples/video.html"),
        thumbnails: resolve(__dirname, "examples/thumbnails.html"),
        "virtual-texture": resolve(__dirname, "examples/virtual-texture.html"),
        "virtual-texture-gl": resolve(__dirname, "examples/virtual-texture-gl.html"),
        "video-gl": resolve(__dirname, "examples/video-gl.html"),
        "thumbnails-gl": resolve(__dirname, "examples/thumbnails-gl.html"),
        "three-envmap-gl": resolve(__dirname, "examples/three-envmap-gl.html"),
        "three-envmap": resolve(__dirname, "examples/three-envmap.html"),
        realtime: resolve(__dirname, "examples/realtime.html"),
        "realtime-gl": resolve(__dirname, "examples/realtime-gl.html"),
        unaligned: resolve(__dirname, "examples/unaligned.html"),
        compat: resolve(__dirname, "examples/compat.html"),
        "three-basic": resolve(__dirname, "examples/three-basic.html"),
        "three-basic-gl": resolve(__dirname, "examples/three-basic-gl.html"),
        "three-gltf": resolve(__dirname, "examples/three-gltf.html"),
        "three-gltf-gl": resolve(__dirname, "examples/three-gltf-gl.html"),
        "three-3d-tiles": resolve(__dirname, "examples/three-3d-tiles.html")
      }
    },
    target: "es2022",
    sourcemap: false,
    minify: true
  }
})
