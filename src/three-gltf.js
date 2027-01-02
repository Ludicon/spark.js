import * as THREE from "three"
import { SparkExternalTexture } from "./three.js"

const Channel = {
  R: 1, // 0001
  G: 2, // 0010
  B: 4, // 0100
  A: 8, // 1000
  RG: 3, // 0011
  RGB: 7, // 0111
  RGBA: 15 // 1111
}

// The wrap modes of a glTF sampler, as Spark wrap modes. The default is to repeat.
const WrapMode = {
  33071: "clamp",
  33648: "mirror",
  10497: "repeat"
}

// The three.js formats of the uncompressed WebGL textures. Compressed formats match the GL constants.
const UncompressedFormats = {
  0x8229: THREE.RedFormat, // R8
  0x822b: THREE.RGFormat, // RG8
  0x8058: THREE.RGBAFormat, // RGBA8
  0x881a: THREE.RGBAFormat, // RGBA16F
  0x8c3d: THREE.RGBFormat, // RGB9_E5
  0x8c43: THREE.RGBAFormat // SRGB8_ALPHA8
}

let warnedAboutWrapModes = false // Warn only once, applications may load many models.

export class GLTFSparkPlugin {
  constructor(name, parser, spark, options) {
    this.name = name
    this.parser = parser

    this.spark = spark
    this.options = options

    const textureCount = this.parser.json.textures?.length || 0
    const textureColorSpaces = new Array(textureCount).fill(THREE.NoColorSpace)
    const textureChannels = new Array(textureCount).fill(0)
    const textureIsNormal = new Array(textureCount).fill(false)
    const textureIsUncompressed = new Array(textureCount).fill(false)

    function assignTexture(index, channels, colorSpace, isNormal, isUncompressed) {
      if (index === undefined) return

      textureChannels[index] |= channels

      if (colorSpace) {
        textureColorSpaces[index] = colorSpace
      }
      if (isNormal) {
        textureIsNormal[index] = true

        // Normal map unpacking not supported in three.js prior to r182
        if (!("NormalRGPacking" in THREE)) {
          textureChannels[index] |= Channel.RGB
        }
      }
      if (isUncompressed) {
        textureIsUncompressed[index] = true
      }
    }

    for (const materialDef of this.parser.json.materials) {
      const baseColorTextureIndex = materialDef.pbrMetallicRoughness?.baseColorTexture?.index
      if (baseColorTextureIndex !== undefined) {
        textureColorSpaces[baseColorTextureIndex] = THREE.SRGBColorSpace
        textureChannels[baseColorTextureIndex] |= Channel.RGB

        // Base color texture expects alpha when alpha mode is MASK or BLEND.
        if (materialDef.alphaMode == "MASK" || materialDef.alphaMode == "BLEND") {
          textureChannels[baseColorTextureIndex] |= Channel.A
        }
      }

      assignTexture(materialDef.normalTexture?.index, Channel.RG, THREE.NoColorSpace, true)
      assignTexture(materialDef.emissiveTexture?.index, Channel.RGB, THREE.SRGBColorSpace)
      assignTexture(materialDef.occlusionTexture?.index, Channel.R)
      assignTexture(materialDef.pbrMetallicRoughness?.metallicRoughnessTexture?.index, Channel.G | Channel.B)

      // KHR_materials_anisotropy - RG contains direction, B contains strength.
      const anisotropyDef = materialDef.extensions?.KHR_materials_anisotropy
      if (anisotropyDef) {
        assignTexture(anisotropyDef.anisotropyTexture?.index, Channel.RGB)
      }

      // KHR_materials_clearcoat
      const clearcoatDef = materialDef.extensions?.KHR_materials_clearcoat
      if (clearcoatDef) {
        assignTexture(clearcoatDef.clearcoatTexture?.index, Channel.RGB, THREE.SRGBColorSpace)
        assignTexture(clearcoatDef.clearcoatRoughnessTexture?.index, Channel.R)
        assignTexture(clearcoatDef.clearcoatNormalTexture?.index, Channel.RG, THREE.NoColorSpace, true)
      }

      // KHR_materials_diffuse_transmission
      const diffuseTransmissionDef = materialDef.extensions?.KHR_materials_diffuse_transmission
      if (diffuseTransmissionDef) {
        assignTexture(diffuseTransmissionDef.diffuseTransmissionTexture?.index, Channel.A)
        assignTexture(diffuseTransmissionDef.diffuseTransmissionColorTexture?.index, Channel.RGB, THREE.SRGBColorSpace)
      }

      // KHR_materials_iridescence
      const iridescenceDef = materialDef.extensions?.KHR_materials_iridescence
      if (iridescenceDef) {
        assignTexture(iridescenceDef.iridescenceTexture?.index, Channel.R)
        assignTexture(iridescenceDef.iridescenceThicknessTexture?.index, Channel.G)
      }

      // KHR_materials_sheen
      const sheenDef = materialDef.extensions?.KHR_materials_sheen
      if (sheenDef) {
        assignTexture(sheenDef.sheenColorTexture?.index, Channel.RGB, THREE.SRGBColorSpace)
        assignTexture(sheenDef.sheenRoughnessTextureIndex?.index, Channel.A)
      }

      // KHR_materials_specular
      const specularDef = materialDef.extensions?.KHR_materials_specular
      if (specularDef) {
        assignTexture(specularDef.specularTexture?.index, Channel.RGB, THREE.SRGBColorSpace)
        assignTexture(specularDef.specularColorTexture?.index, Channel.A)
      }

      // KHR_materials_transmission
      const transmissionDef = materialDef.extensions?.KHR_materials_transmission
      if (transmissionDef) {
        assignTexture(transmissionDef.transmissionTexture?.index, Channel.R)
      }

      // KHR_materials_volume
      const volumeDef = materialDef.extensions?.KHR_materials_volume
      if (volumeDef) {
        assignTexture(volumeDef.thicknessTexture?.index, Channel.G)
      }
    }

    this.textureColorSpaces = textureColorSpaces
    this.textureChannels = textureChannels
    this.textureIsNormal = textureIsNormal
    this.textureIsUncompressed = textureIsUncompressed
  }

  loadTexture(textureIndex) {
    const tex = this.parser.json.textures[textureIndex]
    const imageIndex = tex.source ?? tex.extensions.EXT_texture_webp?.source ?? tex.extensions.EXT_texture_avif?.source
    const colorSpace = this.textureColorSpaces[textureIndex]
    const channels = this.textureChannels[textureIndex]
    const isNormal = this.textureIsNormal[textureIndex]
    const isUncompressed = this.textureIsUncompressed[textureIndex]

    let format
    if (channels & Channel.A) {
      format = "rgba" + (colorSpace === THREE.SRGBColorSpace ? "-srgb" : "")
    } else if (channels & Channel.B) {
      format = "rgb" + (colorSpace === THREE.SRGBColorSpace ? "-srgb" : "")
    } else if (channels & Channel.G) {
      format = "rg"
    } else {
      format = "r"
    }

    if (isUncompressed) {
      format = ""
    } else if (isNormal) {
      format = "normal"
    }

    const sampler = this.parser.json.samplers?.[tex.sampler]
    // The encoder takes a single wrap mode, so we assume that wrapT is the same as wrapS.
    const wrap = WrapMode[sampler?.wrapS] ?? "repeat"
    if (format && wrap !== (WrapMode[sampler?.wrapT] ?? "repeat") && !warnedAboutWrapModes) {
      warnedAboutWrapModes = true
      console.warn(`spark.js: texture ${textureIndex} has different wrapS and wrapT modes. Only wrapS is supported, and is used for both.`)
    }

    // Loaders only receive the URL of the image, so each texture gets its own, with its settings. GLTFLoader
    // loads each image once, so textures that share an image get the format and wrap mode of the first one.
    let loader
    if (!format) {
      // three.js sets the wrap mode of the textures that it uploads.
      loader = new THREE.TextureLoader()
    } else {
      const [channelNames, suffix] = format.split("-")
      loader = new SparkLoader(
        this.parser.fileLoader.manager,
        this.spark,
        { ...this.options, wrap, ...(isNormal && { normal: true }) },
        isNormal ? "rg" : channelNames,
        suffix === "srgb" ? THREE.SRGBColorSpace : THREE.NoColorSpace
      )
    }

    return this.parser.loadTextureImage(textureIndex, imageIndex, loader)
  }
}

class SparkLoader extends THREE.TextureLoader {
  constructor(manager, spark, options, format, colorSpace = THREE.NoColorSpace) {
    super(manager)
    this.spark = spark
    this.format = format
    this.colorSpace = colorSpace
    this.options = options
  }

  load(url, onLoad, onProgress, onError) {
    const format = this.format
    const srgb = this.colorSpace === THREE.SRGBColorSpace
    const mips = (this.options.mips || this.options.generateMipmaps) ?? true // If mips not specified, default to true
    const normal = this.options.normal // this.format == "rg"

    this.spark
      .encodeTexture(url, {
        format,
        srgb,
        mips,
        normal,
        wrap: this.options.wrap,
        preferLowQuality: this.options.preferLowQuality,
        compress: this.options.compress
      })
      .then(textureObject => {
        // Spark returns a GPUTexture, SparkGL an object with a .texture property. The external texture
        // destroys it when it is disposed.
        const isWebGL = textureObject.texture !== undefined
        const texture = new SparkExternalTexture(textureObject)
        if (isWebGL) {
          texture.format = UncompressedFormats[textureObject.format] ?? textureObject.format
          texture.userData.byteLength = textureObject.byteLength
        }
        if (this.format == "rg" && "NormalRGPacking" in THREE) {
          // This is not understood by stock three.js
          // texture.userData.unpackNormal = THREE.NormalRGPacking
          if (!isWebGL) {
            if (texture.format == "bc5-rg-unorm") texture.format = THREE.RED_GREEN_RGTC2_Format
            else if (texture.format == "eac-rg11unorm") texture.format = THREE.RG11_EAC_Format
            else texture.format = THREE.RGFormat
          }
        }
        onLoad(texture)
      })
      .catch(err => {
        // Fallback: load the original image uncompressed
        super.load(
          url,
          tex => {
            tex.colorSpace = this.colorSpace
            onLoad?.(tex)
          },
          onProgress,
          // If the fallback also fails, surface the original encoder error first
          fallbackErr => onError?.(err ?? fallbackErr)
        )
      })
  }
}

export function createSparkPlugins(spark, options = {}) {
  const pluginCache = new WeakMap()

  function getOrCreatePlugin(parser) {
    let plugin = pluginCache.get(parser)
    if (!plugin) {
      plugin = new GLTFSparkPlugin("spark", parser, spark, options)
      pluginCache.set(parser, plugin)
    }
    return plugin
  }

  return ["spark", "EXT_texture_webp", "EXT_texture_avif"].map(name => parser => {
    const plugin = getOrCreatePlugin(parser)
    return { name, loadTexture: idx => plugin.loadTexture(idx) }
  })
}

export function registerSparkLoader(loader, spark, options = {}) {
  for (const callback of createSparkPlugins(spark, options)) {
    loader.register(callback)
  }
}
