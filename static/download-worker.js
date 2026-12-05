// download-worker.js
// Zips animation frames off the main thread. Receives { pngItems, svgItems }, each a list of
// { filename, data } where data is a Blob, and posts the finished archive back as a Blob.

// Served next to this file (a copy of JSZip 3.10.1), so exports don't depend on a CDN
importScripts('jszip.min.js');

const post = (message) => self.postMessage(message);

const addItems = (folder, items, extension, status) => {
  items.forEach(({ filename, data }, i) => {
    folder.file(`${filename}.${extension}`, data);
    if (i % 10 === 0 || i === items.length - 1) {
      post({ status, current: i + 1, total: items.length, percentage: Math.round(((i + 1) / items.length) * 100) });
    }
  });
};

self.onmessage = async function(e) {
  const { pngItems = [], svgItems = [] } = e.data;
  try {
    const zip = new JSZip();
    addItems(zip.folder('png'), pngItems, 'png', 'progress-png');
    addItems(zip.folder('svg'), svgItems, 'svg', 'progress-svg');

    post({ status: 'compressing' });
    const blob = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    }, (metadata) => {
      post({ status: 'compression-progress', percentage: Math.round(metadata.percent) });
    });

    post({ status: 'complete', blob, size: blob.size });
  } catch (error) {
    post({ status: 'error', message: error.message });
  }
};
