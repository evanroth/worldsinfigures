import * as d3 from 'd3'
import { layerTypes } from '../../data/LayerData'
import { projectionsList, projectionsMap } from '../../modules/Projections'
import { getImageData, projectImageData, drawGeoJsonTiledCanvas, drawGeoJsonTiledSVG } from './RenderHelper'

export const getProjectionFromState = (projectionAttributes, canvasAttributes, offsetFactor = { x: 0, y: 0 }) => {
  let { scale, rotateX, rotateY, rotateZ, translateX, translateY, projection } = projectionAttributes
  const { canvasWidth, canvasHeight, canvasTX, canvasTY } = canvasAttributes
  const tX = translateX + (canvasTX || 0)
  const tY = translateY + (canvasTY || 0)
  const offsetXValue = offsetFactor.x * (2 * Math.PI * scale)
  const offsetYValue = offsetFactor.y * (Math.PI * scale)

  let proj = projectionsMap[projection].fn()

  if (proj.scale) proj = proj.scale(scale)
  if (proj.translate) proj = proj.translate([offsetXValue + canvasWidth / 2 + canvasWidth * (tX - 50) / 50, offsetYValue + canvasHeight / 2 + canvasHeight * (tY - 50) / 50])
  if (proj.rotate) proj = proj.rotate([rotateX, rotateY, rotateZ])
  if (proj.precision) proj = proj.precision(0.01)

  return proj
}

export const getTiledProjections = (projectionAttributes, canvasAttributes, renderOptions) => {
  let mainProjection = getProjectionFromState(projectionAttributes, canvasAttributes)
  let tiledProjections = []
  let minX = 0, maxX = 0, minY = 0, maxY = 0        
  
  if (renderOptions.tileVectors) {
    minX = minY = -1
    maxX = maxY = 1
  }

  for (let offsetX = minX; offsetX <= maxX; offsetX++) {
    for (let offsetY = minY; offsetY <= maxY; offsetY++) {
      let p = getProjectionFromState(projectionAttributes, canvasAttributes, { x: offsetX, y: offsetY })
      tiledProjections.push({ offsetX, offsetY, p })
    }
  }

  return { mainProjection, tiledProjections }
}

// renderOptions.lineScale is set when rendering at a different resolution than the on-screen
// preview (e.g. exporting at 100% while the preview is at 50%), so line weights keep the same
// proportions in the exported file as on screen.
const getLayerDrawingOptions = (layer, renderOptions) => ({
  ...layer.style,
  lineScale: renderOptions.lineScale || 1
})

const getBackground = (renderOptions) => renderOptions.background || { mode: 'image' }

// Gradients span the whole canvas; when clipping to the Earth bounds only the part inside the globe shows.
const getGradientGeometry = (background, width, height) => {
  if (background.gradientDirection == 'horizontal') return { type: 'linear', x1: 0, y1: 0, x2: width, y2: 0 }
  if (background.gradientDirection == 'radial') return { type: 'radial', cx: width / 2, cy: height / 2, r: Math.sqrt(width * width + height * height) / 2 }
  return { type: 'linear', x1: 0, y1: 0, x2: 0, y2: height }
}

const createBackgroundGradient = (context, background, width, height) => {
  const g = getGradientGeometry(background, width, height)
  const gradient = (g.type == 'radial')
    ? context.createRadialGradient(g.cx, g.cy, 0, g.cx, g.cy, g.r)
    : context.createLinearGradient(g.x1, g.y1, g.x2, g.y2)
  gradient.addColorStop(0, background.gradientStart)
  gradient.addColorStop(1, background.gradientEnd)
  return gradient
}

export const renderLayersToCanvas = (targetCanvas, bufferCanvas, rasterData, layers, projectionAttributes, canvasAttributes, renderOptions) => {
  const { mainProjection, tiledProjections } = getTiledProjections(projectionAttributes, canvasAttributes, renderOptions)

  const canvasWidth = targetCanvas.width, canvasHeight = targetCanvas.height      
  const canvasContext = targetCanvas.getContext('2d')
  const bufferContext = bufferCanvas.getContext('2d')

  // Clear canvas
  canvasContext.clearRect(0, 0, canvasWidth, canvasHeight);
  canvasContext.save()

  // Clip to earth bounds
  if (renderOptions.clipToEarthBounds) {
    const clipGenerator = d3.geoPath().projection(mainProjection).context(canvasContext)
    canvasContext.beginPath()
    clipGenerator({type: "Sphere"}) 
    canvasContext.clip()    
  }

  // Draw background: projected raster image, solid color or gradient
  if (layers.mainImage.visible) {
    const background = getBackground(renderOptions)
    if (background.mode == 'color') {
      canvasContext.fillStyle = background.color
      canvasContext.fillRect(0, 0, canvasWidth, canvasHeight)
    } else if (background.mode == 'gradient') {
      canvasContext.fillStyle = createBackgroundGradient(canvasContext, background, canvasWidth, canvasHeight)
      canvasContext.fillRect(0, 0, canvasWidth, canvasHeight)
    } else if (rasterData) {
      const projectedImageData = projectImageData(rasterData, mainProjection, canvasContext, canvasWidth, canvasHeight)
      bufferContext.clearRect(0, 0, canvasWidth, canvasHeight);
      bufferContext.putImageData(projectedImageData, 0, 0);
      canvasContext.drawImage(bufferCanvas, 0, 0)
    }
  }

  // Draw vector layers on top of raster image
  Object.values(layers).forEach(l => {
    if (l.type != layerTypes.VECTOR || !l.visible) return
    drawGeoJsonTiledCanvas(tiledProjections, l.geojsonObject, canvasContext, getLayerDrawingOptions(l, renderOptions), l.preserveOriginalStyle)
  })

  canvasContext.restore()
}

export const renderLayersToSVG = (svgId, layers, projectionAttributes, canvasAttributes, renderOptions) => {
  const { mainProjection, tiledProjections } = getTiledProjections(projectionAttributes, canvasAttributes, renderOptions)

  // Clear SVG, and size it to the canvas being rendered. Exports render at full resolution,
  // so without this the exported SVG keeps the preview's width/height and crops the drawing.
  const svg = d3.select(`#${svgId}`)
  svg.selectAll('*').remove()
  svg.attr('width', canvasAttributes.canvasWidth).attr('height', canvasAttributes.canvasHeight)

  Object.values(layers).forEach(l => {
    if (l.type != layerTypes.VECTOR) return
    if (!l.visible) return
    drawGeoJsonTiledSVG(tiledProjections, l.geojsonObject, svgId, getLayerDrawingOptions(l, renderOptions), l.preserveOriginalStyle)
  })
}