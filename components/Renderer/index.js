import * as d3 from 'd3'
import { layerTypes } from '../../data/LayerData'
import { projectionsList, projectionsMap } from '../../modules/Projections'
import { drawGeoJsonTiledCanvas, drawGeoJsonTiledSVG, getSvgPaint } from './RenderHelper'
import { projectImageData } from './ProjectImage'
import { getMapAreas } from './MapArea'

// Draw the background image on a grid of exact points with interpolation in between: about twice as
// fast, within a quarter of an image pixel (see ProjectImage.js). false: every pixel worked out exactly.
const IMAGE_GRID = true

// clipMargin: when given, projected geometry is cut off that many pixels outside the canvas.
// Without it, paths run far past the canvas edges (to huge coordinates for some projections),
// which bloats the exported SVG and goes beyond what editors like Illustrator can handle.
export const getProjectionFromState = (projectionAttributes, canvasAttributes, offsetFactor = { x: 0, y: 0 }, clipMargin = null) => {
  let { scale, rotateX, rotateY, rotateZ, translateX, translateY, projection } = projectionAttributes
  const { canvasWidth, canvasHeight, canvasTX, canvasTY } = canvasAttributes
  const tX = translateX + (canvasTX || 0)
  const tY = translateY + (canvasTY || 0)
  // Regional maps are scaled up to show their region (see Projections.js); copies of the map (Repeat
  // Map) are placed one map-width (or height) of the projection's actual scale apart
  const projectionScale = scale * projectionsMap[projection].scaleFactor
  const offsetXValue = offsetFactor.x * (2 * Math.PI * projectionScale)
  const offsetYValue = offsetFactor.y * (Math.PI * projectionScale)

  let proj = projectionsMap[projection].fn()

  if (proj.scale) proj = proj.scale(projectionScale)
  if (proj.translate) proj = proj.translate([offsetXValue + canvasWidth / 2 + canvasWidth * (tX - 50) / 50, offsetYValue + canvasHeight / 2 + canvasHeight * (tY - 50) / 50])
  if (proj.rotate) proj = proj.rotate([rotateX, rotateY, rotateZ])
  if (proj.precision) proj = proj.precision(0.01)
  if (clipMargin != null && proj.clipExtent) proj = proj.clipExtent([[-clipMargin, -clipMargin], [canvasWidth + clipMargin, canvasHeight + clipMargin]])

  return proj
}

// Whether a tiled copy of the world reaches the canvas at all. Copies that don't are skipped: besides
// being wasted work, some projections (e.g. Mercator) turn the clip rectangle inside out for them,
// which leaves stray shapes outside the canvas.
const isTileVisible = (projectionAttributes, canvasAttributes, offset, margin) => {
  const { canvasWidth, canvasHeight } = canvasAttributes
  const p = getProjectionFromState(projectionAttributes, canvasAttributes, offset)
  const [[x0, y0], [x1, y1]] = d3.geoPath().projection(p).bounds({ type: 'Sphere' })
  return !(x1 < -margin || y1 < -margin || x0 > canvasWidth + margin || y0 > canvasHeight + margin)
}

export const getTiledProjections = (projectionAttributes, canvasAttributes, renderOptions, clipMargin = null) => {
  let mainProjection = getProjectionFromState(projectionAttributes, canvasAttributes, { x: 0, y: 0 }, clipMargin)
  let tiledProjections = []
  let minX = 0, maxX = 0, minY = 0, maxY = 0

  if (renderOptions.tileVectors) {
    minX = minY = -1
    maxX = maxY = 1
  }

  for (let offsetX = minX; offsetX <= maxX; offsetX++) {
    for (let offsetY = minY; offsetY <= maxY; offsetY++) {
      const offset = { x: offsetX, y: offsetY }
      if ((offsetX || offsetY) && clipMargin != null && !isTileVisible(projectionAttributes, canvasAttributes, offset, clipMargin)) continue
      let p = getProjectionFromState(projectionAttributes, canvasAttributes, offset, clipMargin)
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

// How far outside the canvas geometry is kept. Clipping a shape adds edges along the clip
// rectangle; keeping that rectangle a few line widths outside the canvas keeps those edges
// (and their miter joins) out of sight, so clipping never shows up in the image.
// The vector layers to draw: switched on, and loaded (a layer is loaded when first switched on)
const isDrawnVectorLayer = (l) => l.type == layerTypes.VECTOR && l.visible && !!l.geojsonObject

const getClipMargin = (layers, renderOptions) => {
  const lineScale = renderOptions.lineScale || 1
  const maxLineWidth = Object.values(layers).reduce((acc, l) => {
    if (!isDrawnVectorLayer(l)) return acc
    return Math.max(acc, ((l.style && l.style.lineWidth) || 1) * lineScale)
  }, 1)
  return Math.ceil(maxLineWidth * 6) + 2
}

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

// draft: optional { canvas, width, height }, to draw the background image at that lower resolution
// (in that canvas) and scale it up to the target canvas, which is much quicker. Lines are always drawn
// at full resolution.
// Returns how long projecting the background image took, and for how many pixels (null when there
// was no image to draw), so the caller can size its drafts.
export const renderLayersToCanvas = (targetCanvas, bufferCanvas, rasterData, layers, projectionAttributes, canvasAttributes, renderOptions, draft = null) => {
  const clipMargin = getClipMargin(layers, renderOptions)
  const { mainProjection, tiledProjections } = getTiledProjections(projectionAttributes, canvasAttributes, renderOptions, clipMargin)
  let rasterStats = null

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
      const width = draft ? draft.width : canvasWidth
      const height = draft ? draft.height : canvasHeight
      // Unless clipped to the Earth bounds, the image carries on past the map's outline, over the whole
      // canvas. With Repeat Map (tiling), each copy of the map gets the image too (unless the canvas is
      // clipped to the main one anyway). Where copies overlap, the one listed first shows: the main
      // one, then those beside it.
      const clipped = !!renderOptions.clipToEarthBounds
      const imageProjections = (renderOptions.tileVectors && !clipped)
        ? [...tiledProjections].sort((a, b) => (Math.abs(a.offsetX) + Math.abs(a.offsetY)) - (Math.abs(b.offsetX) + Math.abs(b.offsetY))).map(t => t.p)
        : [mainProjection]
      const t0 = performance.now()
      const projectedImageData = projectImageData(rasterData, imageProjections, canvasContext, canvasWidth, canvasHeight, width, height, { exact: !IMAGE_GRID, canvasClipped: clipped, wholeCanvas: !clipped })
      rasterStats = { ms: performance.now() - t0, pixels: width * height }
      if (draft) {
        // Its own canvas, sized to the draft (resizing also clears it), so scaling it up doesn't
        // blend in pixels from beyond its edges
        draft.canvas.width = width
        draft.canvas.height = height
        draft.canvas.getContext('2d').putImageData(projectedImageData, 0, 0)
        canvasContext.drawImage(draft.canvas, 0, 0, canvasWidth, canvasHeight)
      } else {
        bufferContext.clearRect(0, 0, canvasWidth, canvasHeight);
        bufferContext.putImageData(projectedImageData, 0, 0);
        canvasContext.drawImage(bufferCanvas, 0, 0)
      }
    }
  }

  // Draw vector layers on top of raster image, kept on the map (see MapArea.js). When clipping to the
  // Earth bounds the canvas is already clipped to it, but lines are still cut as in the SVG: cutting a
  // dashed line restarts its dashes, which would otherwise not line up with the SVG's.
  const vectorLayers = Object.values(layers).filter(isDrawnVectorLayer)
  // One area per copy of the map (with tiling)
  const mapAreas = vectorLayers.length ? getMapAreas(tiledProjections.map(t => t.p), canvasWidth, canvasHeight, clipMargin) : null
  if (mapAreas) mapAreas.forEach(area => { if (area) area.clipFills = !renderOptions.clipToEarthBounds })
  vectorLayers.forEach(l => {
    drawGeoJsonTiledCanvas(tiledProjections, l.geojsonObject, canvasContext, getLayerDrawingOptions(l, renderOptions), l.preserveOriginalStyle, mapAreas)
  })

  canvasContext.restore()
  return rasterStats
}

const SVG_CLIP_ID = 'wif-canvas-clip'
const SVG_MAP_CLIP_ID = 'wif-map-outline'
const SVG_GRADIENT_ID = 'wif-background-gradient'
const SVG_BACKGROUND_NAME = 'Background'

// Group ids become object names in Illustrator, which reads "_" as a space and "_xHH_" as the
// character with hex code HH (e.g. "Centered_Head__x78__2__x28_left_x29_" shows up as
// "Centered Head x 2 (left)"). Everything that isn't allowed in an id, including literal
// underscores, is written as _xHH_; so is an "x" right after a space, which would otherwise
// read as the start of an escape.
const getSvgGroupId = (name, usedIds) => {
  const chars = Array.from(String(name))
  const encoded = chars.map((ch, i) => {
    if (ch == ' ') return '_'
    const afterSpace = i > 0 && chars[i - 1] == ' '
    if (/[A-Za-z]/.test(ch) && !(afterSpace && /[xX]/.test(ch))) return ch
    if (i > 0 && /[0-9.-]/.test(ch)) return ch
    return `_x${ch.codePointAt(0).toString(16).toUpperCase().padStart(2, '0')}_`
  }).join('')
  let id = encoded, n = 2
  while (usedIds[id]) id = `${encoded}_${n++}`
  usedIds[id] = true
  return id
}

const appendSvgGroup = (parent, name, usedIds) => {
  return parent.append('g').attr('id', getSvgGroupId(name, usedIds)).attr('data-name', name)
}

const drawBackgroundSVG = (parent, defs, layer, background, width, height, rasterCanvas, usedIds) => {
  if (!layer || !layer.visible) return
  // The projected image is only embedded when a canvas holding it is passed in (when exporting)
  if (background.mode != 'color' && background.mode != 'gradient' && !rasterCanvas) return

  const group = appendSvgGroup(parent, SVG_BACKGROUND_NAME, usedIds)
  const appendRect = () => group.append('rect').attr('x', 0).attr('y', 0).attr('width', width).attr('height', height)

  if (background.mode == 'color') {
    const paint = getSvgPaint(background.color)
    if (!paint) return
    appendRect()
      .attr('fill', paint.paint)
      .attr('fill-opacity', paint.opacity < 1 ? paint.opacity : null)
  } else if (background.mode == 'gradient') {
    const g = getGradientGeometry(background, width, height)
    const gradient = (g.type == 'radial')
      ? defs.append('radialGradient').attr('cx', g.cx).attr('cy', g.cy).attr('r', g.r).attr('fx', g.cx).attr('fy', g.cy)
      : defs.append('linearGradient').attr('x1', g.x1).attr('y1', g.y1).attr('x2', g.x2).attr('y2', g.y2)
    gradient.attr('id', SVG_GRADIENT_ID).attr('gradientUnits', 'userSpaceOnUse')
    const stops = [[0, background.gradientStart], [1, background.gradientEnd]]
    stops.forEach(([offset, color]) => {
      const paint = getSvgPaint(color) || { paint: '#000000', opacity: 0 }
      gradient.append('stop')
        .attr('offset', offset)
        .attr('stop-color', paint.paint)
        .attr('stop-opacity', paint.opacity)
    })
    appendRect().attr('fill', `url(#${SVG_GRADIENT_ID})`)
  } else {
    group.append('image')
      .attr('x', 0).attr('y', 0).attr('width', width).attr('height', height)
      .attr('preserveAspectRatio', 'none')
      .attr('xlink:href', rasterCanvas.toDataURL('image/png'))
  }
}

// rasterCanvas: a canvas holding the projected background image, already drawn by renderLayersToCanvas.
// Pass it when exporting so the SVG includes the image like the PNG does; leave it out for the
// preview, where encoding the image on every change would slow things down.
export const renderLayersToSVG = (svgId, layers, projectionAttributes, canvasAttributes, renderOptions, rasterCanvas = null) => {
  const { canvasWidth: width, canvasHeight: height } = canvasAttributes
  const clipMargin = getClipMargin(layers, renderOptions)
  const { tiledProjections } = getTiledProjections(projectionAttributes, canvasAttributes, renderOptions, clipMargin)

  // Clear SVG, and size it to the canvas being rendered. Exports render at full resolution,
  // so without this the exported SVG keeps the preview's width/height and crops the drawing.
  const svg = d3.select(`#${svgId}`)
  svg.selectAll('*').remove()
  svg.attr('width', width).attr('height', height).attr('viewBox', `0 0 ${width} ${height}`)

  const defs = svg.append('defs')

  // Crop everything to the canvas (and to the globe when clipping to the Earth bounds), like the PNG.
  // Editors such as Illustrator show this as a clipping mask over the layer groups.
  const clipPath = defs.append('clipPath').attr('id', SVG_CLIP_ID)
  if (renderOptions.clipToEarthBounds) {
    const sphereProjection = getProjectionFromState(projectionAttributes, canvasAttributes, { x: 0, y: 0 }, 0)
    clipPath.append('path').attr('d', d3.geoPath().projection(sphereProjection)({ type: 'Sphere' }) || '')
  } else {
    clipPath.append('rect').attr('x', 0).attr('y', 0).attr('width', width).attr('height', height)
  }
  const content = svg.append('g').attr('clip-path', `url(#${SVG_CLIP_ID})`)

  const usedIds = { [SVG_CLIP_ID]: true, [SVG_GRADIENT_ID]: true }
  drawBackgroundSVG(content, defs, layers.mainImage, getBackground(renderOptions), width, height, rasterCanvas, usedIds)

  // Lines and shapes are kept on the map, as on the canvas (see MapArea.js). Lines are cut, so the
  // file holds no stray pieces even where they would be hidden; filled shapes that reach outside
  // the map are clipped to its outline (unless everything is clipped to the globe already).
  const vectorLayers = Object.keys(layers).filter(k => isDrawnVectorLayer(layers[k]))
  // One area per copy of the map (with tiling), each with its own outline for clipping
  const mapAreas = vectorLayers.length ? getMapAreas(tiledProjections.map(t => t.p), width, height, clipMargin) : null
  if (mapAreas) mapAreas.forEach((area, i) => {
    if (!area) return
    area.clipFills = !renderOptions.clipToEarthBounds
    const id = `${SVG_MAP_CLIP_ID}-${i + 1}`
    usedIds[id] = true
    let clipUrl = null
    area.getSvgClipUrl = () => {
      if (!clipUrl) {
        defs.append('clipPath').attr('id', id)
          .append('path').attr('d', area.getOutline().replace(/(\.\d{3})\d+/g, '$1'))
        clipUrl = `url(#${id})`
      }
      return clipUrl
    }
  })

  // One group per vector layer, named after it
  vectorLayers.forEach(k => {
    const l = layers[k]
    const group = appendSvgGroup(content, l.displayName || k, usedIds)
    drawGeoJsonTiledSVG(tiledProjections, l.geojsonObject, group, getLayerDrawingOptions(l, renderOptions), l.preserveOriginalStyle, mapAreas)
  })
}
