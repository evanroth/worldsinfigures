import * as d3 from 'd3'
import cloneDeep from 'clone-deep'
import colorParse from 'color'
import { recordPath, pathLeavesMap, replayPath, pathData } from './MapArea'

export const getImageData = (image, context, canvasWidth, canvasHeight) => {
    const dx = image.width
    const dy = image.height    
    context.clearRect(0, 0, canvasWidth, canvasHeight);
    context.save()
    context.drawImage(image, 0, 0, dx, dy, 0, 0, canvasWidth, canvasHeight)
    context.restore()
    const imageData = context.getImageData(0, 0, canvasWidth, canvasHeight).data
    return imageData
}

// Dash pattern grows with the line weight so thick dashed lines don't turn into dots.
// At the default weight of 0.5 this gives the original 2px / 2px pattern.
export const getDashPattern = (lineWidth, lineScale = 1) => {
  const dash = Math.max(2, lineWidth * 3) * lineScale
  const gap = Math.max(2, lineWidth * 2) * lineScale
  return [dash, gap]
}

// The fill and stroke of one object: the layer's color (filled or as a line), or with
// preserveOriginalStyle the feature's own fill and stroke where it has them
const getObjectPaints = (properties, color, fillMode, preserveOriginalStyle) => {
  const props = properties || {}
  if (preserveOriginalStyle && (props.fill || props.stroke)) {
    return {
      fill: (props.fill && props.fill != 'none') ? props.fill : null,
      stroke: (props.stroke && props.stroke != 'none') ? props.stroke : null
    }
  }
  return fillMode ? { fill: color, stroke: null } : { fill: null, stroke: color }
}

// area: optional, from getMapArea (MapArea.js), to keep shapes on the map: lines are cut where they
// leave it, and filled shapes that reach outside are clipped to its outline (when area.clipFills).
export const drawGeoJsonCanvas = (geoJson, geoGenerator, context, options, preserveOriginalStyle, area = null) => {
  const { color = 'black', fillMode = false, dashed = false, lineScale = 1 } = options
  const baseLineWidth = options.lineWidth || 0
  const lineWidth = baseLineWidth * lineScale
  const dashPattern = getDashPattern(baseLineWidth, lineScale)

  const drawObject = (object, properties) => {
    const { fill, stroke } = getObjectPaints(properties, color, fillMode, preserveOriginalStyle)
    if (!fill && !stroke) return
    context.save()
    context.lineWidth = lineWidth
    if (fill) context.fillStyle = fill
    if (stroke) context.strokeStyle = stroke
    if (dashed) context.setLineDash(dashPattern)
    if (!area) {
      context.beginPath()
      geoGenerator.context(context)(object)
      if (fill) context.fill()
      if (stroke) context.stroke()
    } else {
      const ops = recordPath(geoGenerator, object)
      const leaves = pathLeavesMap(ops, area)
      if (fill) {
        context.save()
        if (leaves && area.clipFills) context.clip(area.getClipPath())
        context.beginPath()
        replayPath(ops, context)
        context.fill()
        context.restore()
      }
      if (stroke) {
        context.beginPath()
        replayPath(ops, context, leaves ? area : null)
        context.stroke()
      }
    }
    context.restore()
  }

  if (geoJson.features) {
    geoJson.features.forEach(feature => drawObject(feature, feature.properties))
  } else {
    drawObject(geoJson, null)
  }
}

// SVG paints are written as a 6-digit hex color plus a separate opacity: rgba() and 8-digit hex
// colors work in browsers but are not reliably read by editors like Illustrator.
export const getSvgPaint = (color) => {
  if (!color || color == 'none') return null
  try {
    const parsed = colorParse(color)
    return { paint: parsed.hex(), opacity: parsed.alpha() }
  } catch (e) {
    return { paint: color, opacity: 1 }
  }
}

// Mirrors drawGeoJsonCanvas, so the exported SVG looks like the exported PNG.
// target is either the id of an <svg> element or a d3 selection (e.g. a layer's <g>) to draw into.
// area: as for drawGeoJsonCanvas, plus area.getSvgClipUrl(), giving a clip-path value for the outline.
export const drawGeoJsonSvg = (geoJson, geoGenerator, target, options, preserveOriginalStyle, area = null) => {
  const { color = 'black', fillMode = false, dashed = false, lineScale = 1 } = options
  const baseLineWidth = options.lineWidth || 0
  // Canvas ignores a line width of 0 and keeps its default of 1
  const lineWidth = (baseLineWidth * lineScale) || 1
  const dashArray = dashed ? getDashPattern(baseLineWidth, lineScale).join(' ') : null
  const parent = (typeof target === 'string') ? d3.select(`#${target}`) : target
  // Parsed once per color, not once per feature
  const svgPaints = new Map()
  const getPaint = (c) => {
    if (!svgPaints.has(c)) svgPaints.set(c, getSvgPaint(c))
    return svgPaints.get(c)
  }

  const appendElement = (d, fill, stroke, clipPath = null) => {
    // Skip shapes that are entirely outside the visible area
    if (!d) return
    parent.append('path')
      // A thousandth of a pixel is plenty: the full precision only makes files bigger
      .attr('d', d.replace(/(\.\d{3})\d+/g, '$1'))
      .attr('fill', fill ? fill.paint : 'none')
      .attr('fill-opacity', (fill && fill.opacity < 1) ? fill.opacity : null)
      .attr('stroke', stroke ? stroke.paint : 'none')
      .attr('stroke-opacity', (stroke && stroke.opacity < 1) ? stroke.opacity : null)
      .attr('stroke-width', stroke ? lineWidth : null)
      .attr('stroke-dasharray', stroke ? dashArray : null)
      // Canvas' default miter limit is 10, SVG's is 4: match the canvas so sharp corners look the same
      .attr('stroke-miterlimit', stroke ? 10 : null)
      .attr('clip-path', clipPath)
  }

  const drawObject = (object, properties) => {
    const paints = getObjectPaints(properties, color, fillMode, preserveOriginalStyle)
    const fill = getPaint(paints.fill), stroke = getPaint(paints.stroke)
    if (!fill && !stroke) return
    if (!area) {
      appendElement(geoGenerator(object), fill, stroke)
      return
    }
    const ops = recordPath(geoGenerator, object)
    if (!pathLeavesMap(ops, area)) {
      appendElement(pathData(ops), fill, stroke)
      return
    }
    // Partly off the map: the fill clipped to the outline, the line cut, as separate shapes
    if (fill) appendElement(pathData(ops), fill, null, area.clipFills ? area.getSvgClipUrl() : null)
    if (stroke) appendElement(pathData(ops, area), null, stroke)
  }

  if (geoJson.features) {
    geoJson.features.forEach(feature => drawObject(feature, feature.properties))
  } else {
    drawObject(geoJson, null)
  }
}

// areas: optional, one per projection (see drawGeoJsonCanvas)
export const drawGeoJsonTiledCanvas = (projections, geoJson, context, drawingOptions, preserveOriginalStyle, areas = null) => {
  projections.forEach((projection, i) => {
    const { p, offsetX, offsetY } = projection
    const newGeoJson = cloneDeep(geoJson)
    const canvasGenerator = d3.geoPath().projection(p)
    drawGeoJsonCanvas(newGeoJson, canvasGenerator, context, drawingOptions, preserveOriginalStyle, areas ? areas[i] : null)
  })
}

export const drawGeoJsonTiledSVG = (projections, geoJson, target, drawingOptions, preserveOriginalStyle, areas = null) => {
  projections.forEach((projection, i) => {
    const { p, offsetX, offsetY } = projection
    const newGeoJson = cloneDeep(geoJson)
    const svgGenerator = d3.geoPath().projection(p)
    drawGeoJsonSvg(newGeoJson, svgGenerator, target, drawingOptions, preserveOriginalStyle, areas ? areas[i] : null)
  })
}
