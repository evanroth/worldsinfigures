import * as d3GeoProjection from "d3-geo-projection"
import * as d3 from 'd3'
import { getFlagEmojiForProjection, getGenderEmojiForProjection, getYearForProjection } from './ProjectionsMetadata'
import { projectionFixes } from './ProjectionFixes'

const getProjectionDisplayNameFromKey = (k) => {
    return k.substring(3).split("").reduce((acc, val, index) => {
        if (val == val.toUpperCase() && val >= 'A' && index != 0) return acc + ' ' + val
        return acc + val
    }, "")
}

let allProjectionIds = [
    'geoEquirectangular',
    'geoAlbers',
    'geoAlbersUsa',
    'geoAzimuthalEqualArea',
    'geoAzimuthalEquidistant',
    'geoConicConformal',
    'geoConicEqualArea',
    'geoConicEquidistant',
    'geoEqualEarth',
    'geoGnomonic',
    'geoMercator',
    'geoNaturalEarth1',
    'geoOrthographic',
    'geoStereographic',
    'geoTransverseMercator'    
]

Object.keys(d3GeoProjection).forEach(p => allProjectionIds.push(p))

export const DEFAULT_PROJECTION_ID = 'geoEquirectangular'

// Exports of d3-geo-projection that are not ready-to-use projections, left out of the menu.
// Settings saved with one of them are moved to the projection given here.
const excludedProjectionIds = {
    // Deprecated duplicates
    geoNaturalEarth: 'geoNaturalEarth1',
    geoPierceQuincuncial: 'geoPeirceQuincuncial', // misspelling of Peirce
    // Building blocks that need arguments (they throw without them); the menu has ready-made versions
    geoChamberlin: DEFAULT_PROJECTION_ID,
    geoInterrupt: DEFAULT_PROJECTION_ID,
    geoModifiedStereographic: DEFAULT_PROJECTION_ID,
    geoPolyhedral: DEFAULT_PROJECTION_ID,
    geoQuincuncial: DEFAULT_PROJECTION_ID,
    geoTwoPointAzimuthal: DEFAULT_PROJECTION_ID,
    geoTwoPointEquidistant: DEFAULT_PROJECTION_ID,
    // Geometry tools, not projections
    geoProject: DEFAULT_PROJECTION_ID,
    geoQuantize: DEFAULT_PROJECTION_ID,
    geoStitch: DEFAULT_PROJECTION_ID
}

const viableProjectionIds = allProjectionIds.filter(id => id.indexOf('Raw') == -1 && !excludedProjectionIds[id])

export const projectionsList = viableProjectionIds.map(p => {
    const displayName = getProjectionDisplayNameFromKey(p)
    return {
        id: p,
        displayName,
        flagEmoji: getFlagEmojiForProjection(displayName),
        genderEmoji: getGenderEmojiForProjection(displayName),
        year: getYearForProjection(displayName),        
        fn: projectionFixes[p] || d3GeoProjection[p] || d3[p] // a few with their inverse fixed (see ProjectionFixes.js)
    }
})

export const projectionsMap = projectionsList.reduce((acc, val) => {
    acc[val.id] = val
    return acc
}, {})

// A projection id from saved settings, as one the menu offers
export const getAvailableProjectionId = (id) => {
    if (projectionsMap[id]) return id
    return excludedProjectionIds[id] || DEFAULT_PROJECTION_ID
}