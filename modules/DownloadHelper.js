import JSZip from 'jszip'
import { saveAs } from 'file-saver'
import React, { useState, useEffect, useRef } from 'react';

export const downloadContent = (filename, href) => {
    let element = document.createElement('a')

    element.href = href
    element.download = filename      
    element.style.display = 'none';

    document.body.appendChild(element);
    element.click();
    document.body.removeChild(element);
}

export const createAndDownloadText = (filename, text) => {
    const href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(text)
    downloadContent(filename, href)
}

// The SVG element is part of the page: drop its CSS classes (e.g. "hidden") and its id, which mean
// nothing outside it (Illustrator would otherwise name the layer after the id)
const getSvgFileContent = (svgRef) => {
    const markup = svgRef.outerHTML
      .replace(/^<svg([^>]*?) class="[^"]*"/, '<svg$1')
      .replace(/^<svg([^>]*?) id="[^"]*"/, '<svg$1')
    return '<?xml version="1.0" encoding="utf-8"?>' + markup
}

const getSvgBlob = (svgRef) => new Blob([getSvgFileContent(svgRef)], { type: 'image/svg+xml;charset=utf-8' })

// toBlob takes a copy of the canvas straight away, so the canvas can be redrawn while the PNG is encoded
const getPngBlob = (canvasRef) => new Promise((resolve, reject) => {
    canvasRef.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not encode the PNG')), 'image/png')
})

// saveAs releases the temporary download link once the download has started; a link that is never
// released keeps the whole file in memory until the page is closed
export const createAndDownloadSvg = (filename, svgRef) => {
    saveAs(getSvgBlob(svgRef), filename)
}
export const createAndDownloadImage = (filename, canvasRef) => {
    return getPngBlob(canvasRef).then(blob => saveAs(blob, filename))
}

// Collects animation frames and zips them, in a web worker when possible so the page stays responsive.
// Frames are kept as Blobs (binary data the browser holds, rather than JavaScript strings) until the
// archive is built; then the worker is shut down and the frames are released.
// If the worker can't be used (e.g. its script fails to load), the archive is made on the page instead.
// PNGs being encoded at once, at most, while the next frames are drawn (each holds a copy of the canvas)
const MAX_ENCODING = 2;

export class Zipper {
  constructor() {
    this._pngQueue = [];
    this._svgQueue = [];
    this._encoding = [];
    this._worker = null;
    this._pending = null;
    this._progressCallback = null;
    this._compressionCallback = null;
    this._errorCallback = null;
    this._completeCallback = null;
  }

  init() {
    this._pngQueue = [];
    this._svgQueue = [];
    this._encoding = [];
  }

  clear() {
    if (this._worker) {
      this._worker.terminate();
      this._worker = null;
    }
    this._pending = null;
    this._pngQueue = [];
    this._svgQueue = [];
    this._encoding = [];
    this._progressCallback = null;
    this._compressionCallback = null;
    this._errorCallback = null;
    this._completeCallback = null;
  }

  // Enable worker mode
  useWorker(workerPath = '/download-worker.js') {
    try {
      this._worker = new Worker(workerPath);
    } catch (err) {
      console.error('Could not start the zip worker, zipping on the page instead:', err);
      this._worker = null;
      return false;
    }
    this._worker.onmessage = (e) => this._onWorkerMessage(e.data);
    this._worker.onerror = (e) => {
      if (e.preventDefault) e.preventDefault();
      this._onWorkerFailure(new Error(e.message || 'The zip worker failed'));
    };
    return true;
  }

  _onWorkerMessage(data) {
    const { status, message, blob, percentage, current, total } = data;
    if (status === 'progress' || status === 'progress-png' || status === 'progress-svg') {
      if (this._progressCallback) this._progressCallback(percentage, current, total, status);
    } else if (status === 'compressing') {
      if (this._compressionCallback) this._compressionCallback(0);
    } else if (status === 'compression-progress') {
      if (this._compressionCallback) this._compressionCallback(percentage);
    } else if (status === 'complete') {
      if (this._pending) this._pending.resolve(blob);
    } else if (status === 'error') {
      this._onWorkerFailure(new Error(message));
    }
  }

  _onWorkerFailure(err) {
    console.error('Zip worker failed, zipping on the page instead:', err);
    if (this._worker) {
      this._worker.terminate();
      this._worker = null;
    }
    if (this._pending) {
      const { resolve, reject } = this._pending;
      this._zipOnPage().then(resolve, reject);
    }
  }

  // Set callback functions
  onProgress(callback) {
    this._progressCallback = callback;
    return this;
  }

  onCompression(callback) {
    this._compressionCallback = callback;
    return this;
  }

  onError(callback) {
    this._errorCallback = callback;
    return this;
  }

  onComplete(callback) {
    this._completeCallback = callback;
    return this;
  }

  // Add a frame: the canvas as PNG and/or the SVG element. Both are copied straight away, so they can
  // be redrawn as soon as this returns; the PNG is encoded meanwhile.
  async addImage(filename, canvasRef, svgRef) {
    if (svgRef) this._svgQueue.push({ filename, data: getSvgBlob(svgRef) });
    if (!canvasRef) return;
    const item = { filename, data: null };
    this._pngQueue.push(item);
    const encoding = getPngBlob(canvasRef).then(blob => { item.data = blob; });
    encoding.catch(() => {}); // the error is thrown where the encoding is waited for
    this._encoding.push(encoding);
    while (this._encoding.length > MAX_ENCODING) await this._encoding.shift();
  }

  _finishEncoding() {
    const encoding = this._encoding;
    this._encoding = [];
    return Promise.all(encoding);
  }

  _zipInWorker() {
    return new Promise((resolve, reject) => {
      this._pending = { resolve, reject };
      this._worker.postMessage({ pngItems: this._pngQueue, svgItems: this._svgQueue });
    });
  }

  _zipOnPage() {
    const zip = new JSZip();
    const png = zip.folder('png');
    const svg = zip.folder('svg');
    this._pngQueue.forEach(({ filename, data }) => png.file(`${filename}.png`, data));
    this._svgQueue.forEach(({ filename, data }) => svg.file(`${filename}.svg`, data));
    return zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    }, (metadata) => {
      if (this._compressionCallback) this._compressionCallback(Math.round(metadata.percent));
    });
  }

  // Build the archive and download it. Afterwards the zipper is cleared and can't be reused.
  async complete(archiveName) {
    archiveName = archiveName || new Date().getTime();
    const filename = `${archiveName}.zip`;
    try {
      await this._finishEncoding();
      const blob = this._worker ? await this._zipInWorker() : await this._zipOnPage();
      saveAs(blob, filename);
      if (this._completeCallback) this._completeCallback(blob, filename, blob.size);
    } catch (err) {
      if (this._errorCallback) this._errorCallback(err.message);
      throw err;
    } finally {
      this.clear();
    }
  }
}

// React component that uses the Zipper class
const ZipperComponent = ({ 
  onDownloadComplete, 
  useWorker = true, 
  workerPath = '/download-worker.js',
  defaultArchiveName = 'animation-export'
}) => {
  const [status, setStatus] = useState('idle'); // idle, processing, compressing, complete, error
  const [progress, setProgress] = useState(0);
  const [compressionProgress, setCompressionProgress] = useState(0);
  const [error, setError] = useState(null);
  const zipperRef = useRef(null);
  
  // Initialize the zipper
  useEffect(() => {
    zipperRef.current = new Zipper();
    
    if (useWorker) {
      const workerInitialized = zipperRef.current.useWorker(workerPath);
      if (!workerInitialized) {
        console.warn('Web Worker initialization failed, falling back to main thread');
      }
    }
    
    // Set up callbacks
    zipperRef.current
      .onProgress((percentage) => {
        setProgress(percentage);
      })
      .onCompression((percentage) => {
        setStatus('compressing');
        setCompressionProgress(percentage);
      })
      .onError((message) => {
        setStatus('error');
        setError(message);
      })
      .onComplete(() => {
        setStatus('complete');
        if (onDownloadComplete) {
          onDownloadComplete();
        }
      });
    
    return () => {
      if (zipperRef.current) {
        zipperRef.current.clear();
      }
    };
  }, [useWorker, workerPath, onDownloadComplete]);
  
  // Example method to add a canvas to the zip
  const addCanvas = async (filename, canvasElement) => {
    if (zipperRef.current) {
      setStatus('processing');
      await zipperRef.current.addImage(filename, canvasElement, null);
    }
  };
  
  // Example method to add an SVG to the zip
  const addSvg = async (filename, svgElement) => {
    if (zipperRef.current) {
      setStatus('processing');
      await zipperRef.current.addImage(filename, null, svgElement);
    }
  };
  
  // Example method to add both canvas and SVG for the same frame
  const addFrame = async (filename, canvasElement, svgElement) => {
    if (zipperRef.current) {
      setStatus('processing');
      await zipperRef.current.addImage(filename, canvasElement, svgElement);
    }
  };
  
  // Example method to generate and download the zip
  const downloadZip = async (archiveName = defaultArchiveName) => {
    if (zipperRef.current) {
      try {
        await zipperRef.current.complete(archiveName);
        // The zipper will be cleared after completion
        zipperRef.current = new Zipper();
        if (useWorker) {
          zipperRef.current.useWorker(workerPath);
        }
      } catch (err) {
        setStatus('error');
        setError(err.message);
      }
    }
  };
  
  return {
    status,
    progress,
    compressionProgress,
    error,
    addCanvas,
    addSvg,
    addFrame,
    downloadZip,
    zipper: zipperRef.current
  };
};

export default ZipperComponent;