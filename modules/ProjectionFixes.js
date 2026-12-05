import * as d3 from 'd3'
import * as d3GeoProjection from 'd3-geo-projection'

// Projections of d3-geo-projection (2.9.0) whose inverse is wrong over part of the map, which shows
// as the background image in the wrong place (the image is drawn with projection.invert, the lines
// without it), and in maps converted from SVG. Each one here replaces the library's version in the
// menu. They project lines exactly as the library does: only the inverse changes, except for GS50.

const { abs, atan2, asin, cos, sin, sign, sqrt, PI } = Math
const halfPi = PI / 2
const epsilon = 1e-6

// Gilbert: the library rotates lines but not points, so with any rotation the image (and the
// inverse) stayed unrotated while the lines turned
const gilbert = () => {
  const p = d3GeoProjection.geoGilbert()
  let rotation = d3.geoRotation([0, 0, 0])
  const fixed = (point) => p(rotation(point))
  // Every method goes to the library's projection; setters return the fixed one, so chaining keeps it
  Object.keys(p).forEach(key => {
    fixed[key] = (...args) => {
      const result = p[key](...args)
      return result === p ? fixed : result
    }
  })
  fixed.invert = (point) => {
    const q = p.invert(point)
    return q && rotation.invert(q)
  }
  fixed.rotate = (...args) => {
    if (!args.length) return p.rotate()
    p.rotate(args[0])
    rotation = d3.geoRotation(p.rotate())
    return fixed
  }
  return fixed
}

// Van der Grinten IV: the library's inverse gets the southern hemisphere wrong (it doesn't use the
// map's symmetry), stops after one step whenever that step is negative, and near the poles can end
// on a latitude past 90°. This is the same method (Newton's, for B = latitude / 90°) with those
// fixed: a step that would leave the range B is known to be in halves that range instead (along a
// meridian, x falls steadily from the equator to the pole, so the sign of f says which side the
// answer is on).
const vanDerGrinten4Raw = (lambda, phi) => d3GeoProjection.geoVanDerGrinten4Raw(lambda, phi)
vanDerGrinten4Raw.invert = (x, y) => {
  if (!x || !y) return [x, y]
  const ySign = sign(y)
  y = abs(y) / PI
  const x1 = sign(x) * x / halfPi
  const D = (x1 * x1 - 1 + 4 * y * y) / abs(x1)
  const D2 = D * D
  let low = 0, high = 1
  let B = Math.min(Math.max(2 * y, 1e-6), 1 - 1e-6), delta, i = 100
  do {
    const B2 = B * B
    const C = (8 * B - B2 * (B2 + 2) - 5) / (2 * B2 * (B - 1))
    const C_ = (3 * B - B2 * B - 10) / (2 * B2 * B)
    const C2 = C * C
    const BC = B * C
    const B_C = B + C
    const B_C2 = B_C * B_C
    const B_3C = B + 3 * C
    const F = B_C2 * (B2 + C2 * D2 - 1) + (1 - B2) * (B2 * (B_3C * B_3C + 4 * C2) + C2 * (12 * BC + 4 * C2))
    const F_ = -2 * B_C * (4 * BC * C2 + (1 - 4 * B2 + 3 * B2 * B2) * (1 + C_) + C2 * (-6 + 14 * B2 - D2 + (-8 + 8 * B2 - 2 * D2) * C_) + BC * (-8 + 12 * B2 + (-10 + 10 * B2 - D2) * C_))
    const sqrtF = sqrt(F)
    const f = D * (B_C2 + C2 - 1) + 2 * sqrtF - x1 * (4 * B_C2 + D2)
    const f_ = D * (2 * C * C_ + 2 * B_C * (1 + C_)) + F_ / sqrtF - 8 * B_C * (D * (-1 + C2 + B_C2) + 2 * sqrtF) * (1 + C_) / (D2 + 4 * B_C2)
    // f > 0: x is still too large, so the latitude is higher
    if (f > 0) low = B
    else high = B
    let next = B - f / f_
    if (!(next > low && next < high)) next = (low + high) / 2
    delta = next - B
    B = next
  } while (abs(delta) > 1e-12 && --i > 0)
  return [sign(x) * (sqrt(D * D + 4) + D) * PI / 4, ySign * halfPi * B]
}
const vanDerGrinten4 = () => d3.geoProjection(vanDerGrinten4Raw).scale(127.16)

// Hammer Retroazimuthal: a point can be on the front or the back half of the map (the back half is
// drawn turned round), and the inverse has to flip the longitude it finds for the back half. The
// library decides that by the distance from the centre, which is wrong for a third of the map; the
// right test is the longitude itself (past 90°, counting from the projection's own axis; the
// latitude can come out past 90° too, which turns that round: hence the product of cosines). Right
// on the seam between the halves, rounding can pick the wrong one, so there both are tried.
const hammerRetroazimuthalRotation = (phi0) => {
  const sinPhi0 = sin(phi0), cosPhi0 = cos(phi0)
  return (lambda, phi) => {
    const cosPhi = cos(phi), x = cos(lambda) * cosPhi, y = sin(lambda) * cosPhi, z = sin(phi)
    return [atan2(y, x * cosPhi0 - z * sinPhi0), asin(z * cosPhi0 + x * sinPhi0)]
  }
}
const hammerRetroazimuthalRaw = (phi0) => {
  const library = d3GeoProjection.geoHammerRetroazimuthalRaw(phi0)
  const forward = (lambda, phi) => library(lambda, phi)
  const sinPhi0 = sin(phi0)
  const unrotate = hammerRetroazimuthalRotation(-phi0)
  forward.invert = (x, y) => {
    const rho = sqrt(x * x + y * y)
    const sinz = -sin(rho), cosz = cos(rho)
    const a = rho * cosz, b = -y * sinz, c = rho * sinPhi0
    const d = sqrt(a * a + b * b - c * c)
    const phi = atan2(a * c + b * d, b * c - a * d)
    const lambda = atan2(x * sinz, rho * cos(phi) * cosz + y * sin(phi) * sinz)
    const side = cos(lambda) * cos(phi) // < 0: the back half
    const point = unrotate(side < 0 ? -lambda : lambda, phi)
    if (abs(side) > 1e-6) return point
    const other = unrotate(side < 0 ? lambda : -lambda, phi)
    const error = (q) => {
      const back = library(q[0], q[1])
      return abs(back[0] - x) + abs(back[1] - y)
    }
    return error(other) < error(point) ? other : point
  }
  return forward
}
// As in the library, with the fixed inverse
const hammerRetroazimuthal = () => {
  let phi0 = 0
  const m = d3.geoProjectionMutator(hammerRetroazimuthalRaw)
  const p = m(phi0)
  const rotate_ = p.rotate, stream_ = p.stream
  const circle = d3.geoCircle()
  p.parallel = function (_) {
    if (!arguments.length) return phi0 * 180 / PI
    const r = p.rotate()
    return m(phi0 = _ * PI / 180).rotate(r)
  }
  p.rotate = function (_) {
    if (!arguments.length) return (_ = rotate_.call(p), _[1] += phi0 * 180 / PI, _)
    rotate_.call(p, [_[0], _[1] - phi0 * 180 / PI])
    circle.center([-_[0], -_[1]])
    return p
  }
  p.stream = function (stream) {
    stream = stream_(stream)
    stream.sphere = function () {
      stream.polygonStart()
      const e = 1e-2
      let ring = circle.radius(90 - e)().coordinates[0]
      const n = ring.length - 1
      let i = -1
      stream.lineStart()
      while (++i < n) stream.point(ring[i][0], ring[i][1])
      stream.lineEnd()
      ring = circle.radius(90 + e)().coordinates[0]
      stream.lineStart()
      while (--i >= 0) stream.point(ring[i][0], ring[i][1])
      stream.lineEnd()
      stream.polygonEnd()
    }
    return stream
  }
  return p.scale(79.4187).parallel(45).clipAngle(180 - 1e-3)
}

// Polyhedral Collignon: the inverse tries the faces in turn and takes the first whose own inverse
// gives a point on that face. But a face's inverse also gives points for positions off the face, so
// parts of the map (one face entirely) took a point from the wrong face. As in the library, with
// each face's inverse accepting only positions that it projects back to.
const OCTAHEDRON = [[0, 90], [-90, 0], [0, 0], [90, 0], [180, 0], [0, -90]]
const OCTAHEDRON_FACES = [[0, 2, 1], [0, 3, 2], [5, 1, 2], [5, 2, 3], [0, 1, 4], [0, 4, 3], [5, 4, 1], [5, 3, 4]].map(face => face.map(i => OCTAHEDRON[i]))
const polyhedralCollignon = () => {
  const kx = 2 / sqrt(3)
  const collignonK = (a, b) => {
    const p = d3GeoProjection.geoCollignonRaw(a, b)
    return [p[0] * kx, p[1]]
  }
  collignonK.invert = (x, y) => d3GeoProjection.geoCollignonRaw.invert(x / kx, y)
  const faces = OCTAHEDRON_FACES.map(face => {
    const c = d3.geoCentroid({ type: 'MultiPoint', coordinates: face })
    return { face, centroid: c, project: d3.geoProjection(collignonK).translate([0, 0]).scale(1).rotate(c[1] > 0 ? [-c[0], 0] : [180 - c[0], 180]) }
  })
  const faceOf = (lambda, phi) => faces[lambda < -halfPi ? (phi < 0 ? 6 : 4)
    : lambda < 0 ? (phi < 0 ? 2 : 0)
      : lambda < halfPi ? (phi < 0 ? 3 : 1)
        : (phi < 0 ? 7 : 5)]
  faces.forEach(node => {
    const { project, centroid: c } = node
    const invert = project.invert
    // A point on the opposite face, for positions this face doesn't cover: the search then moves on
    const elsewhere = [c[0] > 0 ? c[0] - 180 : c[0] + 180, -c[1]]
    project.invert = (point) => {
      const q = invert(point)
      // A point on another face is turned down by the library anyway
      if (!q || faceOf(q[0] * PI / 180, q[1] * PI / 180) !== node) return q
      const back = project(q)
      return abs(back[0] - point[0]) < epsilon && abs(back[1] - point[1]) < epsilon ? q : elsewhere
    }
  })
  ;[-1, 0, 0, 1, 0, 1, 4, 5].forEach((d, i) => {
    const node = faces[d]
    if (node) (node.children || (node.children = [])).push(faces[i])
  })
  return d3GeoProjection.geoPolyhedral(faces[0], faceOf)
    .angle(-30)
    .scale(121.906)
    .center([0, 48.5904])
}

// Modified Stereographic GS50 (the 50 US states): the library shows 55° around its centre, but past
// about 46° the map folds over itself, so lines from different places overlap and no image can
// match them. All 50 states lie within 43° (the farthest are the western Aleutians), so the map is
// cut at 45°.
const modifiedStereographicGs50 = () => d3GeoProjection.geoModifiedStereographicGs50().clipAngle(45)

export const projectionFixes = {
  geoGilbert: gilbert,
  geoVanDerGrinten4: vanDerGrinten4,
  geoHammerRetroazimuthal: hammerRetroazimuthal,
  geoPolyhedralCollignon: polyhedralCollignon,
  geoModifiedStereographicGs50: modifiedStereographicGs50
}
