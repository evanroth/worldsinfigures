// Base path the site is served under, e.g. '/software/frontier'. Empty when served from the
// domain root. Set at build time with the BASE_PATH environment variable (see next.config.js).
export const BASE_PATH = process.env.BASE_PATH || ''

// Prefix an absolute site path (e.g. '/static/geo/foo.geojson') with the base path
export const assetPath = (path) => `${BASE_PATH}${path}`
