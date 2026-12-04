/* eslint-disable */
const withLess = require('@zeit/next-less')

// fix: prevents error when .less files are required by node
if (typeof require !== 'undefined') {
  require.extensions['.less'] = (file) => {}
}

// Optional sub-path to serve the site from, e.g. BASE_PATH=/software/frontier npm run export
// When set, only the software page is exported, as the index page of that path.
const basePath = process.env.BASE_PATH || ''

module.exports = withLess({
  basePath,
  env: {
    BASE_PATH: basePath
  },
  lessLoaderOptions: {
    javascriptEnabled: true,
  },
  generateBuildId: async () => {
    // For example get the latest git commit hash here
    return 'constant-build-id'
  },
  exportPathMap: async function (
    defaultPathMap,
    { dev, dir, outDir, distDir, buildId }
  ) {
    if (basePath) {
      return {
        '/': { page: '/software' },
      }
    }
    return {
      '/': { page: '/' },
      '/software': { page: '/software' },
      '/software/index': { page: '/software' },
      '/tutorial': { page: '/tutorial' },
      '/tutorial/index': { page: '/tutorial' },
      '/convert': { page: '/convert' },
      '/convert/index': { page: '/convert' },
    }
  },  
})