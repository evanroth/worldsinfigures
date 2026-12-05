import * as d3 from 'd3'
import cloneDeep from 'clone-deep'
import colorParse from 'color'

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

// Projects the equirectangular image sourceData (canvasWidth × canvasHeight pixels) as projection
// draws it on a canvasWidth × canvasHeight canvas. With a smaller targetWidth × targetHeight, it makes
// a lower-resolution copy of the same view instead (a draft, to be scaled up to the canvas size).
// Each pixel samples the point under its centre, aligned the same way as at full size, so the draft
// lines up with the full-quality image.
export const projectImageData = (sourceData, projection, context, canvasWidth, canvasHeight, targetWidth = canvasWidth, targetHeight = canvasHeight) => {
  const target = context.createImageData(targetWidth, targetHeight)
  const data = target.data
  // Target pixel (x, y) shows canvas point (x * kx + ox, y * ky + oy)
  const kx = canvasWidth / targetWidth, ky = canvasHeight / targetHeight
  const ox = (kx - 1) / 2, oy = (ky - 1) / 2

  for (let y = 0, i = 0; y < targetHeight; y++) {
    const canvasY = y * ky + oy
    for (let x = 0; x < targetWidth; x++, i += 4) {
      const p = projection.invert([x * kx + ox, canvasY])
      if (!p) continue
      const λ = p[0], φ = p[1]
      if (λ > 180 || λ < -180 || φ > 90 || φ < -90) {
        data[i] = 242
        data[i + 1] = 242
        data[i + 2] = 252
        data[i + 3] = 255
        continue
      }
      const q = (((90 - φ) / 180 * canvasHeight | 0) * canvasWidth + ((180 + λ) / 360 * canvasWidth | 0)) << 2
      data[i] = sourceData[q]
      data[i + 1] = sourceData[q + 1]
      data[i + 2] = sourceData[q + 2]
      data[i + 3] = 255
    }
  }
  return target
}

// Dash pattern grows with the line weight so thick dashed lines don't turn into dots.
// At the default weight of 0.5 this gives the original 2px / 2px pattern.
export const getDashPattern = (lineWidth, lineScale = 1) => {
  const dash = Math.max(2, lineWidth * 3) * lineScale
  const gap = Math.max(2, lineWidth * 2) * lineScale
  return [dash, gap]
}

export const drawGeoJsonCanvas = (geoJson, geoGenerator, context, options, preserveOriginalStyle) => {
  const { color = 'black', fillMode = false, dashed = false, lineScale = 1 } = options
  const baseLineWidth = options.lineWidth || 0
  const lineWidth = baseLineWidth * lineScale
  const dashPattern = getDashPattern(baseLineWidth, lineScale)

  if (geoJson.features) {
    geoJson.features.forEach(feature => {
      context.save()
      context.lineWidth = lineWidth;
      context.strokeStyle = (preserveOriginalStyle && feature.properties.stroke) ? feature.properties.stroke : color;
      context.fillStyle = (preserveOriginalStyle && feature.properties.fill) ? feature.properties.fill : color;
      if (dashed) context.setLineDash(dashPattern)
      context.beginPath()
      geoGenerator.context(context)(feature)
      if (preserveOriginalStyle && (feature.properties.fill || feature.properties.stroke)) {
        if (feature.properties.fill && feature.properties.fill != 'none') context.fill()
        if (feature.properties.stroke && feature.properties.stroke != 'none') context.stroke()  
      } else {
        if (fillMode) context.fill()
        else context.stroke()
      }
      context.restore()    
    })
  } else {
    context.save()
    context.lineWidth = lineWidth;
    context.strokeStyle = color;
    context.fillStyle = color;
    if (dashed) context.setLineDash(dashPattern)
    context.beginPath()
    geoGenerator.context(context)(geoJson)
    if (fillMode)
        context.fill()
    else
        context.stroke()
    context.restore()  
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
export const drawGeoJsonSvg = (geoJson, geoGenerator, target, options, preserveOriginalStyle) => {
  const { color = 'black', fillMode = false, dashed = false, lineScale = 1 } = options
  const baseLineWidth = options.lineWidth || 0
  // Canvas ignores a line width of 0 and keeps its default of 1
  const lineWidth = (baseLineWidth * lineScale) || 1
  const dashArray = dashed ? getDashPattern(baseLineWidth, lineScale).join(' ') : null
  const parent = (typeof target === 'string') ? d3.select(`#${target}`) : target
  const layerPaint = getSvgPaint(color)

  const appendPath = (object, fill, stroke) => {
    if (!fill && !stroke) return
    const d = geoGenerator(object)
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
  }

  const drawObject = (object, properties) => {
    const props = properties || {}
    if (preserveOriginalStyle && (props.fill || props.stroke)) {
      const fill = props.fill != 'none' ? getSvgPaint(props.fill) : null
      const stroke = props.stroke != 'none' ? getSvgPaint(props.stroke) : null
      appendPath(object, fill, stroke)
    } else if (fillMode) {
      appendPath(object, layerPaint, null)
    } else {
      appendPath(object, null, layerPaint)
    }
  }

  if (geoJson.features) {
    geoJson.features.forEach(feature => drawObject(feature, feature.properties))
  } else {
    drawObject(geoJson, null)
  }
}

export const drawGeoJsonTiledCanvas = (projections, geoJson, context, drawingOptions, preserveOriginalStyle) => {
  projections.forEach(projection => {
    const { p, offsetX, offsetY } = projection
    const newGeoJson = cloneDeep(geoJson)
    const canvasGenerator = d3.geoPath().projection(p)
    drawGeoJsonCanvas(newGeoJson, canvasGenerator, context, drawingOptions, preserveOriginalStyle)
  })
}

export const drawGeoJsonTiledSVG = (projections, geoJson, target, drawingOptions, preserveOriginalStyle) => {
  projections.forEach(projection => {
    const { p, offsetX, offsetY } = projection
    const newGeoJson = cloneDeep(geoJson)
    const svgGenerator = d3.geoPath().projection(p)
    drawGeoJsonSvg(newGeoJson, svgGenerator, target, drawingOptions, preserveOriginalStyle)
  })
}
