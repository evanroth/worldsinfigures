import * as d3 from 'd3'

// Where the map is on the canvas, to keep lines and shapes on it.
//
// Some projections draw parts of lines and shapes outside their outline: d3-geo-projection's
// interrupted and polyhedral projections (and HEALPix) join the pieces of a line across the gaps
// between their lobes, and a few others (e.g. Armadillo, Berghaus, Gingery) leave strands outside the
// map. Lines are cut where they leave the map, keeping those along its edge whole (points within NEAR
// pixels of the outline count as on it), and a filled shape that reaches outside is clipped to the
// outline. Shapes that stay on the map are drawn exactly as before. With tiling, each copy of the map
// keeps only what lies on itself.
//
// Where the map is comes from its outline (the projected Sphere) drawn into a mask, which works for
// any outline d3 can draw. With tiling, the copies of the map are the same map moved, so the outline is
// worked out once and moved into place for each copy: for some projections (e.g. Armadillo) working it
// out is the slowest part.

const SPHERE = { type: 'Sphere' }
const NEAR = 2 // pixels
const STEP = 2 // pixels between the points checked along a line
// The mask is drawn at a lower resolution beyond this many pixels (large exports)
const MAX_MASK_PIXELS = 4000000

const MOVE = 0, LINE = 1, CLOSE = 2, ARC = 3

let maskCanvas = null

const getOutlineOps = (projection) => {
  try {
    return recordPath(d3.geoPath(projection), SPHERE)
  } catch (e) {
    return null
  }
}

// The bounding box of a recorded path: [x0, y0, x1, y1]
const getOpsBounds = (ops) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < ops.length;) {
    if (ops[i] == CLOSE) {
      i += 1
      continue
    }
    const r = (ops[i] == ARC) ? ops[i + 3] : 0
    x0 = Math.min(x0, ops[i + 1] - r)
    y0 = Math.min(y0, ops[i + 2] - r)
    x1 = Math.max(x1, ops[i + 1] + r)
    y1 = Math.max(y1, ops[i + 2] + r)
    i += (ops[i] == ARC) ? 7 : 3
  }
  return [x0, y0, x1, y1]
}

// The outline of each copy of the map as { ops, dx, dy }: its recorded outline is ops moved by (dx, dy).
// Copies that are the first one moved share its outline, worked out over the rectangle that covers what
// any of them shows (where each one is clipped).
const getOutlines = (projections, width, height, margin) => {
  const ref = projections[0]
  const movable = projections.length > 1 && projections.every(p => p.translate && p.clipExtent)
  if (movable) {
    const [tx, ty] = ref.translate()
    const shifts = projections.map(p => {
      const [x, y] = p.translate()
      return [x - tx, y - ty]
    })
    const extent = ref.clipExtent()
    let ops = null
    try {
      ref.clipExtent([
        [Math.min(...shifts.map(([dx]) => -margin - dx)), Math.min(...shifts.map(([, dy]) => -margin - dy))],
        [Math.max(...shifts.map(([dx]) => width + margin - dx)), Math.max(...shifts.map(([, dy]) => height + margin - dy))]
      ])
      ops = getOutlineOps(ref)
    } finally {
      ref.clipExtent(extent)
    }
    if (ops) return shifts.map(([dx, dy]) => ({ ops, dx, dy }))
  }
  return projections.map(p => {
    const ops = getOutlineOps(p)
    return ops ? { ops, dx: 0, dy: 0 } : null
  })
}

// Points on or beyond the edge of the margin count as on the map: nothing is drawn there, except along
// the edge where shapes are clipped
const isBeyondMargin = (x, y, width, height, margin) => !(x > -margin && y > -margin && x < width + margin && y < height + margin)

// Where each copy of the map is (with tiling: each copy keeps only its own lines, so strays from one copy
// don't survive where they cross another). projections: the main projection, or the copies of the map.
// width, height: the canvas size; margin: how far outside the canvas geometry is kept (the projections'
// clip extent). Returns one area per projection; null where the outline can't be worked out (then nothing
// is cut).
export const getMapAreas = (projections, width, height, margin = 0) => {
  const outlines = getOutlines(projections, width, height, margin)
  const paths = new Map() // one canvas path per shared outline
  // A copy whose outline doesn't reach the canvas: anything it draws there is a stray
  const offCanvas = {
    isNear: (x, y) => isBeyondMargin(x, y, width, height, margin),
    getClipPath: () => new Path2D(),
    getOutline: () => ''
  }
  return projections.map((projection, i) => {
    const outline = outlines[i]
    if (!outline) return null
    const { ops, dx, dy } = outline
    if (!ops.length) return { ...offCanvas }
    const [bx0, by0, bx1, by1] = getOpsBounds(ops)
    // The mask covers the outline's bounding box (plus NEAR), within the canvas and margin
    const x0 = Math.max(-margin, Math.floor(bx0 + dx - NEAR - 1)), y0 = Math.max(-margin, Math.floor(by0 + dy - NEAR - 1))
    const x1 = Math.min(width + margin, Math.ceil(bx1 + dx + NEAR + 1)), y1 = Math.min(height + margin, Math.ceil(by1 + dy + NEAR + 1))
    if (!(x1 > x0 && y1 > y0)) return { ...offCanvas }
    if (!paths.has(ops)) {
      const path = new Path2D()
      replayPath(ops, path)
      paths.set(ops, path)
    }
    const path = paths.get(ops)
    const fullWidth = width + 2 * margin, fullHeight = height + 2 * margin
    const scale = Math.min(1, Math.sqrt(MAX_MASK_PIXELS / (fullWidth * fullHeight)))
    const maskWidth = Math.max(1, Math.ceil((x1 - x0) * scale)), maskHeight = Math.max(1, Math.ceil((y1 - y0) * scale))
    if (!maskCanvas) maskCanvas = document.createElement('canvas')
    if (maskCanvas.width < maskWidth || maskCanvas.height < maskHeight) {
      maskCanvas.width = Math.max(maskCanvas.width, maskWidth)
      maskCanvas.height = Math.max(maskCanvas.height, maskHeight)
    }
    // Read back every time: kept in memory rather than on the graphics card
    const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, maskWidth, maskHeight)
    ctx.setTransform(scale, 0, 0, scale, (dx - x0) * scale, (dy - y0) * scale)
    ctx.lineWidth = 2 * NEAR
    ctx.lineJoin = 'round'
    ctx.fill(path)
    ctx.stroke(path)
    const alpha = ctx.getImageData(0, 0, maskWidth, maskHeight).data
    const near = new Uint8Array(maskWidth * maskHeight)
    let any = false
    for (let k = 0, a = 3; k < near.length; k++, a += 4) {
      if (alpha[a]) {
        near[k] = 1
        any = true
      }
    }
    if (!any) return { ...offCanvas }

    let clipPath = null, outlineData = null
    return {
      // Whether canvas point (x, y) is on the map or near its edge
      isNear: (x, y) => {
        if (isBeyondMargin(x, y, width, height, margin)) return true
        const mx = (x - x0) * scale, my = (y - y0) * scale
        if (!(mx >= 0 && my >= 0 && mx < maskWidth && my < maskHeight)) return false
        return near[(my | 0) * maskWidth + (mx | 0)] === 1
      },
      // The outline as a canvas path, for clipping
      getClipPath: () => {
        if (!clipPath) {
          if (!dx && !dy) clipPath = path
          else {
            clipPath = new Path2D()
            clipPath.addPath(path, new DOMMatrix([1, 0, 0, 1, dx, dy]))
          }
        }
        return clipPath
      },
      // The outline as SVG path data, clipped like the copy's shapes
      getOutline: () => {
        if (outlineData == null) outlineData = d3.geoPath(projection)(SPHERE) || ''
        return outlineData
      }
    }
  })
}

// Records what geoGenerator draws for object (in canvas pixels), so it can be drawn as it is or cut.
export const recordPath = (geoGenerator, object) => {
  const ops = []
  const previous = geoGenerator.context()
  geoGenerator.context({
    moveTo: (x, y) => { ops.push(MOVE, x, y) },
    lineTo: (x, y) => { ops.push(LINE, x, y) },
    closePath: () => { ops.push(CLOSE) },
    arc: (x, y, r, a0, a1, ccw) => { ops.push(ARC, x, y, r, a0, a1, ccw ? 1 : 0) }
  })(object)
  geoGenerator.context(previous)
  return ops
}

// Whether any point along the line from (x0, y0) to (x1, y1) is off the map
const segmentLeaves = (area, x0, y0, x1, y1) => {
  const dx = x1 - x0, dy = y1 - y0
  const n = Math.ceil(Math.sqrt(dx * dx + dy * dy) / STEP)
  for (let k = 1; k <= n; k++) {
    if (!area.isNear(x0 + dx * k / n, y0 + dy * k / n)) return true
  }
  return false
}

// Whether a recorded path goes off the map anywhere
export const pathLeavesMap = (ops, area) => {
  let cx = 0, cy = 0, sx = 0, sy = 0
  for (let i = 0; i < ops.length;) {
    switch (ops[i]) {
      case MOVE:
        cx = sx = ops[i + 1]
        cy = sy = ops[i + 2]
        if (!area.isNear(cx, cy)) return true
        i += 3
        break
      case LINE:
        if (segmentLeaves(area, cx, cy, ops[i + 1], ops[i + 2])) return true
        cx = ops[i + 1]
        cy = ops[i + 2]
        i += 3
        break
      case CLOSE:
        if (segmentLeaves(area, cx, cy, sx, sy)) return true
        cx = sx
        cy = sy
        i += 1
        break
      default: // ARC
        if (!area.isNear(ops[i + 1], ops[i + 2])) return true
        i += 7
    }
  }
  return false
}

// Draws a recorded path into ctx (a canvas context or a d3.path): whole, or, with area, only the parts
// on the map (for lines: a cut-off shape would be filled wrongly)
export const replayPath = (ops, ctx, area = null) => {
  if (!area) {
    for (let i = 0; i < ops.length;) {
      switch (ops[i]) {
        case MOVE: ctx.moveTo(ops[i + 1], ops[i + 2]); i += 3; break
        case LINE: ctx.lineTo(ops[i + 1], ops[i + 2]); i += 3; break
        case CLOSE: ctx.closePath(); i += 1; break
        default: ctx.arc(ops[i + 1], ops[i + 2], ops[i + 3], ops[i + 4], ops[i + 5], !!ops[i + 6]); i += 7
      }
    }
    return
  }

  let cx = 0, cy = 0, sx = 0, sy = 0 // current point and start of the current subpath (as recorded)
  let drawing = false // whether ctx has an open subpath, ending at (tx, ty)
  let tx = 0, ty = 0
  let cut = false // whether the current subpath has been cut

  const segmentTo = (x1, y1, closing) => {
    const x0 = cx, y0 = cy, dx = x1 - x0, dy = y1 - y0
    const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / STEP))
    let lx = x0, ly = y0 // the last point found on the map
    for (let k = 1; k <= n; k++) {
      const qx = (k == n) ? x1 : x0 + dx * k / n, qy = (k == n) ? y1 : y0 + dy * k / n
      if (area.isNear(qx, qy)) {
        if (!drawing) {
          ctx.moveTo(qx, qy)
          tx = qx
          ty = qy
          drawing = true
          cut = true
        }
        lx = qx
        ly = qy
      } else if (drawing) {
        if (lx != tx || ly != ty) ctx.lineTo(lx, ly)
        drawing = false
        cut = true
      }
    }
    if (drawing) {
      if (closing && !cut) ctx.closePath()
      else if (x1 != tx || y1 != ty) ctx.lineTo(x1, y1)
      tx = x1
      ty = y1
    }
    cx = x1
    cy = y1
  }

  for (let i = 0; i < ops.length;) {
    switch (ops[i]) {
      case MOVE:
        cx = sx = ops[i + 1]
        cy = sy = ops[i + 2]
        cut = false
        drawing = area.isNear(cx, cy)
        if (drawing) {
          ctx.moveTo(cx, cy)
          tx = cx
          ty = cy
        }
        i += 3
        break
      case LINE:
        segmentTo(ops[i + 1], ops[i + 2], false)
        i += 3
        break
      case CLOSE:
        segmentTo(sx, sy, true)
        i += 1
        break
      default: { // ARC (a point)
        const x = ops[i + 1], y = ops[i + 2], r = ops[i + 3], a0 = ops[i + 4]
        if (area.isNear(x, y)) {
          ctx.moveTo(x + r * Math.cos(a0), y + r * Math.sin(a0))
          ctx.arc(x, y, r, a0, ops[i + 5], !!ops[i + 6])
        }
        drawing = false
        i += 7
      }
    }
  }
}

// A recorded path as SVG path data (null if nothing is left)
export const pathData = (ops, area = null) => {
  const path = d3.path()
  replayPath(ops, path, area)
  return path.toString() || null
}
