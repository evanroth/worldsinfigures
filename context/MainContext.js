import React from 'react'
import * as d3 from 'd3'
import cloneDeep from 'clone-deep'
import gcd from 'gcd'
import { defaultLayers, layerTypes } from '../data/LayerData'
import { duplicateOnHemispheres } from '../modules/GeoJsonHelper'
import { prepareLayersForExport } from './MainContextHelper'
import { getAvailableProjectionId } from '../modules/Projections'

export const sleep = (s) => new Promise((res, rej) => setTimeout(res, s * 1000))

const MainContext = React.createContext()

export const PROJECTION_ATTRIBUTES = 'projectionAttributes'
export const RENDER_OPTIONS = 'renderOptions'
export const DOWNLOAD_OPTIONS = 'downloadOptions'
export const RENDERERS = {
  canvas: 'CANVAS',
  svg: 'SVG'
}
export const INITIAL_CANVAS_WIDTH = 1920
export const INITIAL_CANVAS_HEIGHT = 1080

const INITIAL_STORAGE_STATE = {
  version: 1,

  canvasAttributes: {
    canvasRatioLocked: true,
    canvasRatioWidth: INITIAL_CANVAS_WIDTH / gcd(INITIAL_CANVAS_WIDTH, INITIAL_CANVAS_HEIGHT),
    canvasRatioHeight: INITIAL_CANVAS_HEIGHT / gcd(INITIAL_CANVAS_WIDTH, INITIAL_CANVAS_HEIGHT),
    canvasDisplayPercentage: 50,
    canvasDisplayWidth: INITIAL_CANVAS_WIDTH,
    canvasDisplayHeight: INITIAL_CANVAS_HEIGHT,
    canvasRatioIndex: 1000
  },

  projectionAttributes: {
    scale: 100,
    rotateX: 0,
    rotateY: 0,
    rotateZ: 0,
    translateX: 50,
    translateY: 50,
    projection: 'geoEquirectangular',
  },

  renderOptions: {
    clipToEarthBounds: false,
    tileVectors: false,
  },

  // What is drawn behind the vector layers: the (projected) image, a solid color, or a gradient
  backgroundOptions: {
    mode: 'image', // 'image' | 'color' | 'gradient'
    color: 'rgba(0, 0, 0, 1)',
    gradientStart: 'rgba(37, 49, 245, 1)',
    gradientEnd: 'rgba(0, 0, 0, 1)',
    gradientDirection: 'vertical' // 'vertical' | 'horizontal' | 'radial'
  },

  downloadOptions: {
    png: true,
    svg: true,
    config: true
  },

  animateOptions: {
    imagesPerArchive: 250,
    exportAsZip: false
  }

  // layers: { ...defaultLayers  }
}

const STORAGE_KEY = '__WORLDVIEWS__'
const getStoredState = () => {
  if (process.browser) {
    if (!window) return INITIAL_STORAGE_STATE

    if (!window.localStorage.getItem(STORAGE_KEY)) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(INITIAL_STORAGE_STATE))
    }

    const state = JSON.parse(window.localStorage.getItem(STORAGE_KEY))
    if (state.version == INITIAL_STORAGE_STATE.version) {
      // Fill in settings added after this state was stored
      const merged = { ...INITIAL_STORAGE_STATE, ...state }
      // A projection that has been taken out of the menu
      const { projection } = merged.projectionAttributes
      const available = getAvailableProjectionId(projection)
      if (available != projection) merged.projectionAttributes = { ...merged.projectionAttributes, projection: available }
      return merged
    }
  }
  
  return INITIAL_STORAGE_STATE
}


export default class MainContextProvider extends React.Component {
    state = {
      ...getStoredState(),
      action: this,
      // layers: { ...defaultLayers  },
      layers: {},
      renderer: RENDERERS.canvas,
      ready: false
    }

    getStateItemsToStore = (state) => {
      return {
        version: state.version,
        canvasAttributes: state.canvasAttributes,
        projectionAttributes: state.projectionAttributes,
        renderOptions: state.renderOptions,
        backgroundOptions: state.backgroundOptions,
        downloadOptions: state.downloadOptions,
        animateOptions: state.animateOptions
        // layers: state.layers
      }
    }

    updateState = (newState) => {
      this.setState(newState, () => {
        if (process.browser) {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.getStateItemsToStore(this.state)))
        }
      })
    }

    // Loading raster and vector data. All files are requested at once: one after the other, each
    // waited for a full round trip to the server before the next was asked for.
    // A vector layer's shapes, from its file (or generated). Throws if the file can't be loaded.
    loadLayerData = async (layer) => {
      let geojsonObject
      if (layer.generatorFunction) {
        geojsonObject = layer.generatorFunction()
      } else {
        const loadedJson = await d3.json(layer.url)
        geojsonObject = layer.jsonToGeojsonFn ? layer.jsonToGeojsonFn(loadedJson) : loadedJson
      }
      return layer.duplicateHemispheres ? duplicateOnHemispheres(geojsonObject) : geojsonObject
    }

    // Only the layers that are switched on are loaded at first (the others make up most of the data,
    // and the first drawing waited for all of them); the others are loaded when switched on.
    loadLayers = async () => {
      const loadedLayers = { ...defaultLayers }
      const vectorKeys = Object.keys(loadedLayers).filter(k => loadedLayers[k].type === layerTypes.VECTOR && loadedLayers[k].visible)
      await Promise.all(vectorKeys.map(async (key) => {
        try {
          loadedLayers[key] = { ...loadedLayers[key], geojsonObject: await this.loadLayerData(loadedLayers[key]) }
        } catch (e) {
          console.error('Could not load the layer data, the layer will not be shown:', loadedLayers[key].url, e)
          delete loadedLayers[key]
        }
      }))
      this.updateState({ layers: loadedLayers, ready: true })
    }

    // Switching on a layer that hasn't been loaded yet: it shows once its data has arrived. If that
    // fails, it is switched off again.
    loadLayerWhenShown = async (layerName) => {
      const layer = this.state.layers[layerName]
      if (!layer || layer.type !== layerTypes.VECTOR || layer.geojsonObject || this._layersLoading.has(layerName)) return
      this._layersLoading.add(layerName)
      let geojsonObject = null, error = null
      try {
        geojsonObject = await this.loadLayerData(layer)
      } catch (e) {
        error = e
      }
      this._layersLoading.delete(layerName)
      const current = this.state.layers[layerName]
      if (!current) return
      if (error) {
        console.error('Could not load the layer data:', layer.url, error)
        window.alert(`The layer "${layer.displayName || layerName}" could not be loaded.`)
      }
      this.updateState({
        layers: {
          ...this.state.layers,
          [layerName]: error ? { ...current, visible: false } : { ...current, geojsonObject }
        }
      })
    }
    _layersLoading = new Set()

    addLayer = (name, layerType, geojson) => {
      const layer = {
        visible: true,
        type: layerType,
        duplicateHemispheres: false,
        preserveOriginalStyle: true,
        displayName: name,
        style: { lineWidth: 2, color: 'blue' },
        geojsonObject: geojson
      }
      const { layers } = this.state
      this.updateState({ 
        layers: {
          ...layers,
          [name]: layer
        }
      })
    }


    updateStateObject = (itemName, newAttributes) => {
      let attributes = { ...this.state[itemName]}
      for (let k in newAttributes) {
        attributes[k] = newAttributes[k]
      }
      this.updateState({ [itemName]: { ...attributes } })
    }

    updateStateItem = (itemName, newValue) => {
      this.updateState({ [itemName]: newValue })
    }

    updateCanvasRatioLocked = (newLocked) => {
      this.updateState({
        ...this.state,
        canvasAttributes: {
          ...this.state.canvasAttributes,
          canvasRatioLocked: newLocked
        }
      })
    }

    updateCanvasDisplayPercentage = (newPercentage) => {
      const { canvasDisplayPercentage } = this.state.canvasAttributes
      const ratio = newPercentage / canvasDisplayPercentage
      const { scale } = this.state.projectionAttributes
      this.updateState({
        ...this.state,
        canvasAttributes: {
          ...this.state.canvasAttributes,
          canvasDisplayPercentage: newPercentage
        },
        projectionAttributes: {
          ...this.state.projectionAttributes,
          scale: scale * ratio
        }
      })
    }

    updateCanvasWidth = (newWidth) => {
      const { canvasRatioLocked, canvasRatioWidth, canvasRatioHeight, canvasDisplayHeight } = this.state.canvasAttributes
      const g = gcd(canvasDisplayHeight, newWidth)
      this.updateState({
        ...this.state,
        canvasAttributes: {
          ...this.state.canvasAttributes,
          canvasDisplayWidth: newWidth,
          canvasDisplayHeight: canvasRatioLocked ? (newWidth * canvasRatioHeight / canvasRatioWidth) : canvasDisplayHeight,
          canvasRatioWidth: canvasRatioLocked ? canvasRatioWidth : (newWidth / g),
          canvasRatioHeight: canvasRatioLocked ? canvasRatioHeight : (canvasDisplayHeight / g)
        }
      })
    }

    updateCanvasHeight = (newHeight) => {
      const { canvasRatioLocked, canvasRatioWidth, canvasRatioHeight, canvasDisplayWidth } = this.state.canvasAttributes
      const g = gcd(canvasDisplayWidth, newHeight)
      this.updateState({
        ...this.state,
        canvasAttributes: {
          ...this.state.canvasAttributes,
          canvasDisplayHeight: newHeight,
          canvasDisplayWidth: canvasRatioLocked ? (newHeight * canvasRatioWidth / canvasRatioHeight) : canvasDisplayWidth,
          canvasRatioWidth: canvasRatioLocked ? canvasRatioWidth : (canvasDisplayWidth / g),
          canvasRatioHeight: canvasRatioLocked ? canvasRatioHeight : (newHeight / g)
        }
      })
    }

    updateCanvasRatio = (newRatioWidth, newRatioHeight, newRatioIndex) => {
      const g = gcd(newRatioHeight, newRatioWidth)
      const currHeight = this.state.canvasAttributes.canvasDisplayHeight
      this.updateState({
        ...this.state,
        canvasAttributes: {
          ...this.state.canvasAttributes,
          canvasRatioWidth: newRatioWidth / g,
          canvasRatioHeight: newRatioHeight / g,
          canvasDisplayWidth: currHeight * (newRatioWidth / newRatioHeight),
          canvasRatioIndex: newRatioIndex
        }
      })
    }

    updateLayerVisibility = (layerName, visible) => {
      this.updateState({
        ...this.state,
        layers: {
          ...this.state.layers,
          [layerName]: {
            ...this.state.layers[layerName],
            visible
          }
        }
      })
      if (visible) this.loadLayerWhenShown(layerName)
    }

    updateLayerColor = (layerName, color) => {
      this.updateState({
        ...this.state,
        layers: {
          ...this.state.layers,
          [layerName]: {
            ...this.state.layers[layerName],
            style: {
              ...this.state.layers[layerName].style,
              color
            }
          }
        }
      })
    }

    // Merge new style attributes (e.g. { lineWidth: 2 } or { dashed: true }) into a layer's style
    updateLayerStyle = (layerName, styleAttributes) => {
      this.updateState({
        ...this.state,
        layers: {
          ...this.state.layers,
          [layerName]: {
            ...this.state.layers[layerName],
            style: {
              ...this.state.layers[layerName].style,
              ...styleAttributes
            }
          }
        }
      })
    }

    parseStateForDownload = () => {
      const { layers, projectionAttributes, renderOptions, backgroundOptions } = this.state

      const stateToExport = {
        projectionAttributes,
        renderOptions,
        backgroundOptions,
        layers: prepareLayersForExport(layers)
      }

      return JSON.stringify(stateToExport, null, 4)
    }

    render() {
        const context = { ...this.state }
        const { children } = this.props

        return (
            <MainContext.Provider value={context}>
                { children }
            </MainContext.Provider>
        )
    }
}

export const withMainContext = (mapping) => Component => props => {
    return (
        <MainContext.Consumer>
            {(context) => <Component {...props} {...mapping(context, props)}/>}
        </MainContext.Consumer>
    )
}