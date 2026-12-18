import * as d3 from 'd3'

// Draws the background image in the chosen projection.
//
// For every pixel of the canvas, this needs the point of the world the pixel shows
// (projection.invert). That is slow: a few hundred nanoseconds per pixel, and much more for
// projections whose inverse is found by successive approximation (e.g. Winkel Tripel).
//
// With "Clip to Earth bounds", only pixels inside the map's outline (the projection's sphere) are
// worked out. Without it, the image carries on past the outline, wherever the projection's inverse
// gives a point (wholeCanvas): for some projections the image simply continues (e.g. Stereographic),
// for others it repeats, smears or breaks up into stripes. That is wanted, as part of the picture;
// it does make the slowest projections slower.
//
// Optionally (not exact), the inverse is worked out exactly only on a grid, and positions in between
// are interpolated from the surrounding grid points. Each grid cell is checked at its centre and the
// middle of each side: where interpolating would be off by more than TOLERANCE (at the edge of the
// map, across the date line, near the poles, wherever the projection bends sharply), the cell is
// split into four and checked again, down to MIN_CELL pixels, below which every pixel is worked out
// exactly. The grid is only used inside the outline: outside it, the inverse can jump from one pixel to
// the next (fine stripes), which the checks would miss.

export const OUTSIDE_COLOR = [242, 242, 252]

const CELL = 16 // pixels
const MIN_CELL = 4 // pixels
const TOLERANCE = 0.25 // largest interpolation error allowed, in pixels of the source image

// What a point of the canvas shows, as bit flags. 0: a point on the map.
// 1, 2, 4, 8: beyond the map's longitude or latitude range (drawn in OUTSIDE_COLOR).
const NO_POINT = 16 // the projection gives no position (the pixel is left as it is)
const NAN_POINT = 32 // the position is undefined (the pixel takes the image's first pixel, as it always has)
const PARTLY_NAN_POINT = 64
// Kinds of point that a whole cell can be filled with, when all its checked points share one
const FILLABLE_KINDS = 1 | 2 | 4 | 8 | NO_POINT | NAN_POINT

const SPHERE = { type: 'Sphere' }

const pointKind = (λ, φ) => {
  if (λ !== λ || φ !== φ) return (λ !== λ && φ !== φ) ? NAN_POINT : PARTLY_NAN_POINT
  return (λ > 180 ? 1 : 0) | (λ < -180 ? 2 : 0) | (φ > 90 ? 4 : 0) | (φ < -90 ? 8 : 0)
}

let maskCanvas = null

// How much of each target pixel the map's outline covers (cover, 0-255), which of the projections
// covers it most (owner, only when there are several), and the box of target pixels each one
// touches. Target pixel (x, y) shows canvas point (x * kx + ox, y * ky + oy): the outline is drawn
// shifted so each pixel's coverage is centred on that point. Returns null if an outline can't be
// drawn.
const getMapCoverage = (projections, targetWidth, targetHeight, kx, ky, ox, oy) => {
  const n = targetWidth * targetHeight
  const cover = new Uint8Array(n)
  const owner = projections.length > 1 ? new Uint8Array(n) : null
  const best = owner ? new Uint8Array(n) : null
  const boxes = []
  if (!maskCanvas) maskCanvas = document.createElement('canvas')
  if (maskCanvas.width != targetWidth || maskCanvas.height != targetHeight) {
    maskCanvas.width = targetWidth
    maskCanvas.height = targetHeight
  }
  // Read back every time: kept in memory rather than on the graphics card
  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })
  // Canvas point (cx, cy) is target point ((cx - ox) / kx + 0.5, (cy - oy) / ky + 0.5)
  const tx = 0.5 - ox / kx, ty = 0.5 - oy / ky
  try {
    projections.forEach((projection, index) => {
      // The part of the target the outline can touch
      const [[bx0, by0], [bx1, by1]] = d3.geoPath(projection).bounds(SPHERE)
      const allFinite = [bx0, by0, bx1, by1].every(v => isFinite(v))
      const x0 = allFinite ? Math.max(0, Math.floor(bx0 / kx + tx) - 1) : 0
      const y0 = allFinite ? Math.max(0, Math.floor(by0 / ky + ty) - 1) : 0
      const x1 = allFinite ? Math.min(targetWidth, Math.ceil(bx1 / kx + tx) + 1) : targetWidth
      const y1 = allFinite ? Math.min(targetHeight, Math.ceil(by1 / ky + ty) + 1) : targetHeight
      if (!(x1 > x0 && y1 > y0)) return

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(x0, y0, x1 - x0, y1 - y0)
      ctx.setTransform(1 / kx, 0, 0, 1 / ky, tx, ty)
      ctx.beginPath()
      d3.geoPath(projection, ctx)(SPHERE)
      ctx.fill()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      const alpha = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data

      let touched = false
      for (let y = y0, k = 3; y < y1; y++) {
        for (let x = x0, j = y * targetWidth + x0; x < x1; x++, j++, k += 4) {
          const a = alpha[k]
          if (!a) continue
          touched = true
          // Coverage adds up, so where two copies of the map meet the seam is fully covered
          cover[j] = Math.min(255, cover[j] + a)
          if (owner && a > best[j]) {
            best[j] = a
            owner[j] = index
          }
        }
      }
      if (touched) boxes.push({ index, x0, y0, x1, y1 })
    })
  } catch (e) {
    return null
  }
  return { cover, owner, boxes }
}

// Projects the equirectangular image sourceData (canvasWidth × canvasHeight pixels) as the
// projection draws it on a canvasWidth × canvasHeight canvas. With a smaller targetWidth ×
// targetHeight, it makes a lower-resolution copy of the same view instead (a draft, to be scaled up
// to the canvas size). Each pixel samples the point under its centre, aligned the same way as at
// full size, so the draft lines up with the full-quality image.
//
// projections: one projection, or several copies of the map side by side (tiles), each drawn within
// its own outline. Options:
// - exact: work out every pixel exactly, no grid.
// - canvasClipped: the canvas is clipped to the map's outline. The outside is left transparent and
//   pixels at the edge are drawn whole: the clip smooths the edge.
// - wholeCanvas: the first projection is drawn wherever it gives a point, outline or not. Any other
//   copies are drawn over that, within their outlines.
export const projectImageData = (sourceData, projections, context, canvasWidth, canvasHeight, targetWidth = canvasWidth, targetHeight = canvasHeight, { exact = false, canvasClipped = false, wholeCanvas = false } = {}) => {
  if (!Array.isArray(projections)) projections = [projections]
  const target = context.createImageData(targetWidth, targetHeight)
  const data = target.data
  // Target pixel (x, y) shows canvas point (x * kx + ox, y * ky + oy)
  const kx = canvasWidth / targetWidth, ky = canvasHeight / targetHeight
  const ox = (kx - 1) / 2, oy = (ky - 1) / 2
  // Pixels of the source image per degree
  const lonScale = canvasWidth / 360, latScale = canvasHeight / 180

  const coverage = getMapCoverage(projections, targetWidth, targetHeight, kx, ky, ox, oy)
  const wholeBox = { index: 0, x0: 0, y0: 0, x1: targetWidth, y1: targetHeight }
  // The outlines to draw within. null: draw everywhere (for wholeCanvas, until the first projection is done)
  let cover = (coverage && !wholeCanvas) ? coverage.cover : null
  const owner = coverage && coverage.owner
  // Edge pixels are blended with what is around the map, unless the canvas clip smooths the edge instead
  const blendEdges = !canvasClipped

  if (cover && !canvasClipped) {
    const outside = new Uint8ClampedArray([...OUTSIDE_COLOR, 255])
    new Uint32Array(data.buffer).fill(new Uint32Array(outside.buffer)[0])
  }

  // Whether target pixel j is drawn with projection number tile, and how strongly (0: not at all)
  const strength = (j, tile) => {
    if (!cover) return 255
    if (owner && owner[j] != tile) return 0
    return cover[j]
  }

  // Pixel i (byte offset) gets colour (r, g, b), c: coverage
  const writeColor = (i, r, g, b, c) => {
    if (c < 255 && blendEdges) {
      if (!data[i + 3]) {
        // Nothing drawn around the map here: a see-through edge
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = c
        return
      }
      const k = c / 255, l = 1 - k
      data[i] = r * k + data[i] * l
      data[i + 1] = g * k + data[i + 1] * l
      data[i + 2] = b * k + data[i + 2] * l
    } else {
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
    }
    data[i + 3] = 255
  }
  // Pixel i (byte offset) gets source pixel q (byte offset)
  const writeSource = (i, q, c) => writeColor(i, sourceData[q], sourceData[q + 1], sourceData[q + 2], c)

  const setPixel = (i, λ, φ, c) => {
    if (λ > 180 || λ < -180 || φ > 90 || φ < -90) {
      data[i] = OUTSIDE_COLOR[0]
      data[i + 1] = OUTSIDE_COLOR[1]
      data[i + 2] = OUTSIDE_COLOR[2]
      data[i + 3] = 255
      return
    }
    writeSource(i, (((90 - φ) / 180 * canvasHeight | 0) * canvasWidth + ((180 + λ) / 360 * canvasWidth | 0)) << 2, c)
  }

  // Target pixel j at (x, y), drawn with strength c. A pixel the outline only partly covers may
  // sample a point just outside the map, where the inverse can give any point of the world: those
  // are checked by projecting the point back, and if it doesn't land on the pixel, the pixel takes
  // the colour of a neighbour inside the map instead (see fillEdges).
  const roundTripTolerance = Math.max(1, kx, ky) // canvas pixels
  const failedEdges = []
  const projectPixel = (projection, j, x, y, c) => {
    const cx = x * kx + ox, cy = y * ky + oy
    const p = projection.invert([cx, cy])
    if (c < 255) {
      const back = p && projection(p)
      if (!back || !(Math.abs(back[0] - cx) <= roundTripTolerance && Math.abs(back[1] - cy) <= roundTripTolerance)) {
        failedEdges.push(j)
        return
      }
    }
    if (p) setPixel(j << 2, p[0], p[1], c)
  }

  const fillEdges = () => {
    for (const j of failedEdges) {
      const x = j % targetWidth, y = (j - x) / targetWidth
      let from = -1
      for (let dy = -1; dy <= 1 && from < 0; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy
          if (nx < 0 || ny < 0 || nx >= targetWidth || ny >= targetHeight) continue
          const n = ny * targetWidth + nx
          if (cover[n] == 255 && (!owner || owner[n] == owner[j])) {
            from = n
            break
          }
        }
      }
      if (from >= 0) writeColor(j << 2, data[from << 2], data[(from << 2) + 1], data[(from << 2) + 2], cover[j])
    }
  }

  const projectBlock = (projection, tile, x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0, j = y * targetWidth + x0; x < x1; x++, j++) {
        const c = strength(j, tile)
        if (c) projectPixel(projection, j, x, y, c)
      }
    }
  }

  // Whether any pixel of the block is drawn with projection number tile
  const anyDrawn = (tile, x0, y0, x1, y1) => {
    if (!cover) return true
    for (let y = y0; y < y1; y++) {
      for (let j = y * targetWidth + x0, end = j + x1 - x0; j < end; j++) if (strength(j, tile)) return true
    }
    return false
  }

  // Whether the block lies entirely inside the outline of projection number tile
  const allInside = (tile, x0, y0, x1, y1) => {
    if (!coverage) return false
    for (let y = y0; y < y1; y++) {
      for (let j = y * targetWidth + x0, end = j + x1 - x0; j < end; j++) if (coverage.cover[j] < 255 || (owner && owner[j] != tile)) return false
    }
    return true
  }

  const drawWithGrid = (projection, tile, box) => {
    const sample = (x, y) => {
      const p = projection.invert([x * kx + ox, y * ky + oy])
      if (!p) return { l: NaN, f: NaN, kind: NO_POINT }
      return { l: p[0], f: p[1], kind: pointKind(p[0], p[1]) }
    }

    // Whether point m is within TOLERANCE of the interpolated position (l, f)
    const isClose = (m, l, f) => Math.abs(m.l - l) * lonScale <= TOLERANCE && Math.abs(m.f - f) * latScale <= TOLERANCE

    // Fills the cell by interpolating between its corners a (top left), b (top right), c (bottom left) and d (bottom right)
    const interpolate = (x0, y0, x1, y1, size, a, b, c, d) => {
      for (let y = y0; y < y1; y++) {
        const t = (y - y0) / size
        const l0 = a.l + (c.l - a.l) * t, f0 = a.f + (c.f - a.f) * t
        const dl = (b.l + (d.l - b.l) * t - l0) / size, df = (b.f + (d.f - b.f) * t - f0) / size
        for (let x = 0, j = y * targetWidth + x0; x < x1 - x0; x++, j++) {
          const s = strength(j, tile)
          if (!s) continue
          if (s < 255) {
            projectPixel(projection, j, x0 + x, y, s)
            continue
          }
          const λ = l0 + dl * x, φ = f0 + df * x
          writeSource(j << 2, (((90 - φ) / 180 * canvasHeight | 0) * canvasWidth + ((180 + λ) / 360 * canvasWidth | 0)) << 2, s)
        }
      }
    }

    const fill = (x0, y0, x1, y1, point) => {
      if (point.kind == NO_POINT) return
      for (let y = y0; y < y1; y++) {
        for (let x = x0, j = y * targetWidth + x0; x < x1; x++, j++) {
          const s = strength(j, tile)
          if (s == 255) setPixel(j << 2, point.l, point.f, s)
          else if (s) projectPixel(projection, j, x, y, s)
        }
      }
    }

    const cell = (x0, y0, size, a, b, c, d) => {
      if (x0 >= targetWidth || y0 >= targetHeight) return
      const x1 = Math.min(x0 + size, targetWidth), y1 = Math.min(y0 + size, targetHeight)
      if (size <= MIN_CELL) {
        projectBlock(projection, tile, x0, y0, x1, y1)
        return
      }
      const h = size / 2
      const top = sample(x0 + h, y0), bottom = sample(x0 + h, y0 + size)
      const left = sample(x0, y0 + h), right = sample(x0 + size, y0 + h)
      const centre = sample(x0 + h, y0 + h)
      const anyKind = a.kind | b.kind | c.kind | d.kind | top.kind | bottom.kind | left.kind | right.kind | centre.kind
      if (anyKind == 0) {
        // All on the map: interpolate if that's accurate (which it can't be across the date line)
        const lonSpread = Math.max(a.l, b.l, c.l, d.l) - Math.min(a.l, b.l, c.l, d.l)
        if (lonSpread < 180 &&
          isClose(top, (a.l + b.l) / 2, (a.f + b.f) / 2) &&
          isClose(bottom, (c.l + d.l) / 2, (c.f + d.f) / 2) &&
          isClose(left, (a.l + c.l) / 2, (a.f + c.f) / 2) &&
          isClose(right, (b.l + d.l) / 2, (b.f + d.f) / 2) &&
          isClose(centre, (a.l + b.l + c.l + d.l) / 4, (a.f + b.f + c.f + d.f) / 4)) {
          interpolate(x0, y0, x1, y1, size, a, b, c, d)
          return
        }
      } else {
        // All off the map in the same way (e.g. all beyond the poles): fill
        const sharedKind = a.kind & b.kind & c.kind & d.kind & top.kind & bottom.kind & left.kind & right.kind & centre.kind
        if (sharedKind & FILLABLE_KINDS) {
          fill(x0, y0, x1, y1, a)
          return
        }
      }
      // Quarters with nothing to draw are skipped
      const quarters = [[x0, y0, a, top, left, centre], [x0 + h, y0, top, b, centre, right], [x0, y0 + h, left, centre, c, bottom], [x0 + h, y0 + h, centre, right, bottom, d]]
      quarters.forEach(([qx, qy, qa, qb, qc, qd]) => {
        if (qx < targetWidth && qy < targetHeight && anyDrawn(tile, qx, qy, Math.min(qx + h, targetWidth), Math.min(qy + h, targetHeight))) cell(qx, qy, h, qa, qb, qc, qd)
      })
    }

    // Grid points are worked out when a cell that needs them is drawn, so the area around the map costs nothing
    const gx0 = Math.floor(box.x0 / CELL), gy0 = Math.floor(box.y0 / CELL)
    const gx1 = Math.ceil(box.x1 / CELL), gy1 = Math.ceil(box.y1 / CELL)
    const columns = gx1 - gx0 + 1
    const corners = new Array(columns * (gy1 - gy0 + 1))
    const corner = (gx, gy) => {
      const k = (gy - gy0) * columns + (gx - gx0)
      return corners[k] || (corners[k] = sample(gx * CELL, gy * CELL))
    }
    for (let gy = gy0; gy < gy1; gy++) {
      for (let gx = gx0; gx < gx1; gx++) {
        const x0 = gx * CELL, y0 = gy * CELL
        const x1 = Math.min(x0 + CELL, targetWidth), y1 = Math.min(y0 + CELL, targetHeight)
        if (!anyDrawn(tile, x0, y0, x1, y1)) continue
        // Drawing everywhere, and (partly) outside the map: every pixel exactly
        if (!cover && !allInside(tile, x0, y0, x1, y1)) {
          projectBlock(projection, tile, x0, y0, x1, y1)
          continue
        }
        cell(x0, y0, CELL, corner(gx, gy), corner(gx + 1, gy), corner(gx, gy + 1), corner(gx + 1, gy + 1))
      }
    }
  }

  const draw = (b) => {
    if (exact) projectBlock(projections[b.index], b.index, b.x0, b.y0, b.x1, b.y1)
    else drawWithGrid(projections[b.index], b.index, b)
  }

  if (wholeCanvas || !coverage) {
    draw(wholeBox)
    if (coverage) {
      // The other copies, over the first one (which is drawn already, its own outline included)
      cover = coverage.cover
      coverage.boxes.filter(b => b.index != 0).forEach(draw)
    }
  } else {
    coverage.boxes.forEach(draw)
  }
  if (cover) fillEdges()
  return target
}
