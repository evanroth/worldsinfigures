import React from 'react'
import Style from '../static/styles/main.less'
import classnames from 'classnames'
import Dropzone from 'react-dropzone'
import Modal from '@material-ui/core/Modal'
import Backdrop from '@material-ui/core/Backdrop'
import Fade from '@material-ui/core/Fade'
import { MuiThemeProvider, createMuiTheme } from '@material-ui/core/styles';  
import { withMainContext, RENDERERS } from '../context/MainContext'
import shortid from 'shortid'
import * as EventsHelper from '../modules/MouseEventsHelper'
import { getImageData } from './Renderer/RenderHelper'
import { createAndDownloadImage, createAndDownloadSvg, createAndDownloadText, Zipper } from '../modules/DownloadHelper'
import ControlPanel from '../components/ControlPanel'
import { renderLayersToCanvas, renderLayersToSVG } from './Renderer'
import ExportDialog from './ExportDialog'
import { assetPath } from '../modules/Paths'

// Lets the browser show what changed (it only repaints between tasks): resolves once a frame has been
// drawn. A hidden page draws no frames, so then it doesn't wait.
const nextPaint = () => new Promise(resolve => {
  if (document.hidden) return resolve()
  let done = false
  const finish = () => {
    if (done) return
    done = true
    resolve()
  }
  requestAnimationFrame(() => setTimeout(finish, 0))
  setTimeout(finish, 100) // in case the page is hidden meanwhile
})

const FORBIDDEN_COLORS = [5, 7]
const COLORS = [
  ['#2531f5', 'white'],
  ['#ef8732', 'black'],
  ['#75fb4c', 'black'],
  ['#964b00', 'black'],
  ['#737f8f', 'black'],
  ['#ffffff', 'black'],
  ['#e93423', 'white'],
  ['#000000', 'white'],
  ['#ffff55', 'black'],
  ['#8218f6', 'white'],
  ['#ed72b1', 'black'],
  ['#75fbfe', 'black']
]
const NO_COLORS = COLORS.length

const getRandomColor = () => {
  let color = parseInt(Math.floor(Math.random() * NO_COLORS))
  while (FORBIDDEN_COLORS.includes(color))
    color = parseInt(Math.floor(Math.random() * NO_COLORS))
  return color
}

const theme = createMuiTheme({
    typography: { 
       fontSize: 10
    }
 }) 

const RESIZING = {
    NO: 0,
    HORIZONTAL_LEFT: 1,
    HORIZONTAL_RIGHT: 2,
    VERTICAL_TOP: 3,
    VERTICAL_BOTTOM: 4
}

const SVG_ID = 'svgProjection'
const BORDER_HOVER_THRESHOLD = 10

// While the map is being dragged (on the canvas, or with a slider), the background image is drawn at
// a lower resolution, so the map keeps up with the mouse; lines stay sharp. The resolution is chosen
// from how long the full-quality image took, so a draft takes about DRAFT_TARGET_MS whatever the
// canvas size and projection. Full quality follows when the mouse button is released, or when the
// changes pause for DRAFT_SETTLE_MS (while the button is still held, only if that's quick: up to
// DRAFT_HELD_FULL_MAX_MS, so pausing mid-drag doesn't freeze the drag).
const DRAFT_TARGET_MS = 35
const DRAFT_MIN_SCALE = 0.125
const DRAFT_MAX_SCALE = 0.8 // above this, the full-quality image is quick enough on its own
const DRAFT_BURST_MS = 250 // a change this soon after the previous one is part of a drag (e.g. arrow keys held on a slider)
const DRAFT_SETTLE_MS = 150
const DRAFT_HELD_FULL_MAX_MS = 250

class Main extends React.PureComponent {
    state = {
      isCanvasResizing: RESIZING.NO,
      imageChanged: false,
      renderingModalOpen: false,
      renderingTotalFrames: 0,
      renderingCurrentFrame: 0
    }

    constructor(props) {
      super(props)
      this.lastWindowTouch = { x: 0, y: 0 }
      this.isCanvasTouching = false
      this.lastCanvasTouch = { x: 0, y: 0 }
      this.canvasTranslate = { dx: 0, dy: 0 }
      // Bumped whenever a new background image finishes loading, to know when to re-read its pixels
      this._imageVersion = 0
      this._rasterCache = null
      this._renderFrame = null
      // Drafts while dragging (see DRAFT_TARGET_MS)
      this._pointerHeld = false
      this._lastChangeAt = -Infinity
      this._draftWanted = false
      this._draftShown = false
      this._settleTimer = null
      this._rasterMsPerPixel = null
      this._draftCanvas = null
    }

    // Callbacks for when DOM objects are created
    onImageRef = (i) => {
      if (!i) return
      this._image = i
      this._image.src=assetPath("/static/images/test.png") 
    }
    onImageLoad = () => {
      this._imageVersion++
      this.scheduleRender(false)
    }
    onCanvasRef = (c) => { this._canvas = c }
    onSecondaryCanvasRef = (c) => { this._canvas2 = c }
    onExportCanvasRef = (c) => { this._exportCanvas = c }
    onExportBufferCanvasRef = (c) => { this._exportBufferCanvas = c }
    onSvgRef = (s) => { this._svg = s }


    // Convenience getters
    get canvasContext() { return this._canvas.getContext('2d') }
    get secondaryCanvasContext() { return this._canvas2.getContext('2d') }
    get canvasWidth() { return this._canvas.width }
    get canvasHeight() { return this._canvas.height }
    get exportCanvasWidth() { return this._exportCanvas.width }
    get exportCanvasHeight() { return this._exportCanvas.height }

    // The background image, resampled to the canvas size. Re-reading it takes a few ms, so for the
    // preview it is kept until the image or the canvas size changes. Export sizes can be very large:
    // they are only kept while an animation is being exported (every frame needs the same).
    getRasterData = (bufferCanvas, width, height, isPreview) => {
      const slot = isPreview ? '_rasterCache' : (this._animating ? '_exportRasterCache' : null)
      const c = slot && this[slot]
      if (c && c.imageVersion == this._imageVersion && c.width == width && c.height == height) return c.data
      const data = getImageData(this._image, bufferCanvas.getContext('2d'), width, height)
      if (slot) this[slot] = { imageVersion: this._imageVersion, width, height, data }
      return data
    }

    // The resolution for a draft of the preview's background image, as a fraction of the canvas
    // size, or null when a draft isn't needed (or nothing has been measured yet)
    getDraftSize = (width, height) => {
      if (!this._rasterMsPerPixel) return null
      const fullMs = this._rasterMsPerPixel * width * height
      const scale = Math.sqrt(DRAFT_TARGET_MS / fullMs)
      if (scale > DRAFT_MAX_SCALE) return null
      // In steps of 5%, so the sharpness doesn't flicker from one frame to the next
      const stepped = Math.max(DRAFT_MIN_SCALE, Math.round(scale * 20) / 20)
      if (!this._draftCanvas) this._draftCanvas = document.createElement('canvas')
      return { canvas: this._draftCanvas, width: Math.max(1, Math.round(width * stepped)), height: Math.max(1, Math.round(height * stepped)) }
    }

    // Layer rendering. withSvg: also draw the SVG version, which is only needed when exporting (or
    // when the SVG renderer is the one on screen). draft: for the preview, draw the background image
    // at a lower resolution if that's worth it. Returns whether it did.
    renderMap = (canvas, bufferCanvas, { projectionAttributes: optProjectionAttributes, withSvg = false, draft = false } = {}) => {
      const projectionAttributes = optProjectionAttributes || this.props.projectionAttributes
      const { layers, backgroundOptions } = this.props
      const isPreview = (canvas === this._canvas)
      // When rendering to the full-resolution export canvas, scale line weights by the same
      // factor as the map itself, so exported lines match the on-screen preview.
      const lineScale = (this._canvas && this._canvas.width) ? canvas.width / this._canvas.width : 1
      const renderOptions = { ...this.props.renderOptions, lineScale, background: backgroundOptions }

      let canvasAttributes = {
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        canvasTX: isPreview ? this.canvasTranslate.dx : 0,
        canvasTY: isPreview ? this.canvasTranslate.dy : 0
      }

      // Canvas rendering. The image's pixels are only needed when it is the background.
      const usesImage = layers.mainImage && layers.mainImage.visible && (!backgroundOptions || !backgroundOptions.mode || backgroundOptions.mode == 'image')
      const rasterData = usesImage ? this.getRasterData(bufferCanvas, canvas.width, canvas.height, isPreview) : null
      const draftSize = (draft && isPreview && rasterData) ? this.getDraftSize(canvas.width, canvas.height) : null
      const rasterStats = renderLayersToCanvas(canvas, bufferCanvas, rasterData, layers, projectionAttributes, canvasAttributes, renderOptions, draftSize)
      // How long the image takes per pixel with the current projection, smoothed over a few redraws
      if (isPreview && rasterStats && rasterStats.pixels) {
        const msPerPixel = rasterStats.ms / rasterStats.pixels
        this._rasterMsPerPixel = this._rasterMsPerPixel ? this._rasterMsPerPixel * 0.6 + msPerPixel * 0.4 : msPerPixel
      }

      // SVG rendering. When exporting, the buffer canvas holds the projected image, which is
      // embedded in the SVG so it matches the PNG.
      if (withSvg) {
        renderLayersToSVG(SVG_ID, layers, projectionAttributes, canvasAttributes, renderOptions, isPreview ? null : bufferCanvas)
      }
      return !!draftSize
    }

    // Redraw the preview at most once per screen refresh, with the latest settings. Updates often
    // arrive faster than a redraw takes (e.g. while dragging a slider); drawing each of them in turn
    // would leave the map lagging further and further behind.
    requestPreviewRender = () => {
      if (this._renderFrame) return
      this._renderFrame = requestAnimationFrame(() => {
        this._renderFrame = null
        if (!this._canvas || !this.props.ready) return
        clearTimeout(this._settleTimer)
        this._draftShown = this.renderMap(this._canvas, this._canvas2, { withSvg: this.props.renderer == RENDERERS.svg, draft: this._draftWanted })
        if (this._draftShown) this._settleTimer = setTimeout(this.onDraftSettled, DRAFT_SETTLE_MS)
      })
    }

    // Called for every change that needs a redraw. A change while a mouse button is held, or right
    // after another change, is part of a drag: it is drawn as a draft.
    // canDraft: false for changes that aren't part of a drag (e.g. a new image has loaded)
    scheduleRender = (canDraft = true) => {
      const now = performance.now()
      this._draftWanted = canDraft && (this._pointerHeld || (now - this._lastChangeAt < DRAFT_BURST_MS))
      this._lastChangeAt = now
      this.requestPreviewRender()
    }

    renderFullQuality = () => {
      if (!this._draftShown) return
      this._draftWanted = false
      this.requestPreviewRender()
    }

    // No changes for DRAFT_SETTLE_MS after a draft
    onDraftSettled = () => {
      if (this._pointerHeld && this._canvas && this._rasterMsPerPixel * this._canvas.width * this._canvas.height > DRAFT_HELD_FULL_MAX_MS) return
      this.renderFullQuality()
    }

    // Mouse buttons (and touches) are followed on the whole window, in the capture phase so this
    // runs before any other handler: a slider or the map may be dragged and released anywhere.
    onWindowPointerDown = (evt) => {
      if (evt.button === 0) this._pointerHeld = true
    }
    onWindowPointerUp = () => {
      if (!this._pointerHeld) return
      this._pointerHeld = false
      // The drag is over: what comes next (e.g. the map's final position) is drawn at full quality
      this._lastChangeAt = -Infinity
      this.renderFullQuality()
    }

    componentDidMount() {
        const { loadLayers } = this.props
        loadLayers()
        window.addEventListener('pointerdown', this.onWindowPointerDown, true)
        window.addEventListener('pointerup', this.onWindowPointerUp, true)
        window.addEventListener('pointercancel', this.onWindowPointerUp, true)
        window.addEventListener('blur', this.onWindowPointerUp)
    }
    componentWillUnmount() {
      if (this._renderFrame) cancelAnimationFrame(this._renderFrame)
      clearTimeout(this._settleTimer)
      window.removeEventListener('pointerdown', this.onWindowPointerDown, true)
      window.removeEventListener('pointerup', this.onWindowPointerUp, true)
      window.removeEventListener('pointercancel', this.onWindowPointerUp, true)
      window.removeEventListener('blur', this.onWindowPointerUp)
    }
    componentDidUpdate(oldProps) {
      if (!this.props.ready) return
      // Settings are replaced (never changed in place) when they change, so comparing references is
      // enough, and much cheaper than comparing contents (which walked every coordinate of every layer)
      const renderRelatedProps = ['projectionAttributes', 'renderOptions', 'backgroundOptions', 'layers', 'canvasAttributes', 'renderer', 'ready']
      if (renderRelatedProps.some(p => this.props[p] !== oldProps[p])) this.scheduleRender()
    }

    // Image downloading
    onDownload = () => {        
        const { projectionAttributes, canvasAttributes } = this.props
        let projAttr = { ...projectionAttributes }
        projAttr.scale *= (100 / canvasAttributes.canvasDisplayPercentage);

        const { parseStateForDownload, downloadOptions } = this.props
        this.renderMap(this._exportCanvas, this._exportBufferCanvas, { projectionAttributes: projAttr, withSvg: downloadOptions.svg })

        const uid = shortid()
        const projectionId = `${projectionAttributes.projection}-${uid}`
        if (downloadOptions.png) createAndDownloadImage(`${projectionId}.png`, this._exportCanvas)
        if (downloadOptions.svg) createAndDownloadSvg(`${projectionId}.svg`, this._svg)
        if (downloadOptions.config) createAndDownloadText(`${projectionId}.txt`, parseStateForDownload())

        this.restorePreviewSvg()
    }

    // The SVG element is shared between the preview and exports. It is only on screen with the SVG
    // renderer: then redraw the preview into it after an export. Otherwise empty it, so it doesn't
    // keep the exported drawing (and its embedded image) in memory.
    restorePreviewSvg = () => {
      if (this.props.renderer == RENDERERS.svg) this.scheduleRender()
      else if (this._svg) this._svg.textContent = ''
    }

    createZipper = () => {
      const zip = new Zipper()
      zip.useWorker(assetPath('/static/download-worker.js'))
      zip.onProgress((percentage, current, total, status) => {
        console.log(`Archiving (${status}): ${percentage}% (${current} / ${total})`)
      })
      zip.onComplete(() => {
        console.log("Archive complete")
      })
      return zip
    }

    onAnimate = async (animationOptions) => {
      const { projectionAttributes, canvasAttributes, animateOptions, downloadOptions } = this.props
      // Frames are saved in the formats checked under Export (PNG if neither is)
      const withSvg = !!downloadOptions.svg
      const withPng = !!downloadOptions.png || !withSvg
      let projAttr = { ...projectionAttributes }
      projAttr.rotateX = animationOptions.x.start
      projAttr.rotateY = animationOptions.y.start
      projAttr.rotateZ = animationOptions.z.start

      projAttr.scale *= (100 / canvasAttributes.canvasDisplayPercentage);
      const mapping = { 'x': 'rotateX', 'y': 'rotateY', 'z': 'rotateZ' }

      // Every active axis turns by its increment each frame, until the axis with the most steps is done.
      // The end angle itself isn't rendered: 0° to 360° in 5° steps gives 72 frames (0°…355°), so a
      // looping animation doesn't show the same view twice.
      const axes = ['x', 'y', 'z'].filter(axis => {
        const { active, increment, total } = animationOptions[axis]
        return active && increment && isFinite(increment) && isFinite(total)
      })
      const totalSteps = Math.max(1, ...axes.map(axis => Math.ceil(Math.abs(animationOptions[axis].total / animationOptions[axis].increment))))

      this.setState({
        renderingModalOpen: true,
        renderingCurrentFrame: 0,
        renderingTotalFrames: totalSteps
      })

      const zipName = {
        root: new Date().getTime(),
        index: 1
      }
      let zip = animateOptions.exportAsZip ? this.createZipper() : null
      this._animating = true

      try {
        for (let frame = 0; frame < totalSteps; frame++) {
          axes.forEach(axis => {
            projAttr[mapping[axis]] = animationOptions[axis].start + frame * animationOptions[axis].increment
          })
          this.renderMap(this._exportCanvas, this._exportBufferCanvas, { projectionAttributes: projAttr, withSvg })

          if (zip) {
            await zip.addImage(frame, withPng ? this._exportCanvas : null, withSvg ? this._svg : null)
          } else {
            if (withSvg) createAndDownloadSvg(`${frame}.svg`, this._svg)
            if (withPng) await createAndDownloadImage(`${frame}.png`, this._exportCanvas)
          }

          this.setState({ renderingCurrentFrame: frame + 1 })
          await nextPaint()

          // Start a new archive every imagesPerArchive frames (but never leave an empty one at the end)
          if (zip && (frame + 1) % animateOptions.imagesPerArchive == 0 && frame + 1 < totalSteps) {
            await zip.complete(`anim-${zipName.root}-part-${zipName.index}`)
            zip = this.createZipper()
            zipName.index++
          }
        }

        if (zip) await zip.complete(`anim-${zipName.root}-part-${zipName.index}`)
      } catch (e) {
        console.error(e)
        window.alert(`The animation export failed: ${e.message}`)
      } finally {
        if (zip) zip.clear()
        this._animating = false
        this._exportRasterCache = null
        this.restorePreviewSvg()
        this.setState({ renderingModalOpen: false })
      }
    }

    onRenderingModalOpen = () => {
      this.setState({ renderingModalOpen: true })
    }
    onRenderingModalClose = () => {
      this.setState({ renderingModalOpen: false })
    }

    // Callback for a new image layer (when an image is dropped)
    onNewFile = (files) => {
        // Dropping an image always shows it, even if the background was set to a color or gradient
        this.props.updateStateObject('backgroundOptions', { mode: 'image' })
        this.setState({ imageChanged: true }, () => {
            const file = files[0]
            const reader = new FileReader()
            reader.addEventListener("load", () => {
                this._image.src = reader.result
            }, false)
            if (file) reader.readAsDataURL(file)    
        })
    }


    // Dragging on the canvas pans the map. The pointer is captured, so the drag keeps following the
    // mouse outside the canvas and always ends (and is saved) when the button is released, wherever that is.
    onCanvasPointerDown = (evt) => {
        if (evt.button !== 0) return
        const currCanvas = evt.currentTarget
        if (EventsHelper.eventOnLeftRightBorder(evt, currCanvas, BORDER_HOVER_THRESHOLD)) return
        if (EventsHelper.eventOnTopBottomBorder(evt, currCanvas, BORDER_HOVER_THRESHOLD)) return
        currCanvas.setPointerCapture(evt.pointerId)
        this.isCanvasTouching = true
        this.lastCanvasTouch = { x: evt.clientX, y: evt.clientY }
        this.canvasTranslate = { dx: 0, dy: 0 }
        currCanvas.style.cursor = 'grabbing'
    }

    onCanvasPointerMove = (evt) => {
        if (!this.isCanvasTouching) return
        // translateX/Y move the map by 1/50 of the canvas size per unit, so this keeps the map under the cursor
        const el = evt.currentTarget
        this.canvasTranslate.dx += (evt.clientX - this.lastCanvasTouch.x) / el.clientWidth * 50
        this.canvasTranslate.dy += (evt.clientY - this.lastCanvasTouch.y) / el.clientHeight * 50
        this.lastCanvasTouch = { x: evt.clientX, y: evt.clientY }
        this.scheduleRender()
    }

    // Also used when the pointer capture is lost (e.g. the window loses focus mid-drag)
    onCanvasPointerUp = (evt) => {
        if (!this.isCanvasTouching) return
        this.isCanvasTouching = false
        evt.currentTarget.style.cursor = 'grab'
        const { projectionAttributes, updateStateObject } = this.props
        const { dx, dy } = this.canvasTranslate
        this.canvasTranslate = { dx: 0, dy: 0 }
        updateStateObject(
          'projectionAttributes',
          {
            translateX: projectionAttributes.translateX + dx,
            translateY: projectionAttributes.translateY + dy
          })
    }

    render() {    
        const { imageChanged, renderingModalOpen, renderingCurrentFrame, renderingTotalFrames } = this.state
        const { canvasAttributes } = this.props
        const { canvasDisplayHeight, canvasDisplayWidth, canvasRatioWidth, canvasRatioHeight, canvasDisplayPercentage } = canvasAttributes
        const canvasRenderWidth = canvasDisplayWidth * canvasDisplayPercentage / 100
        const canvasRenderHeight = canvasDisplayHeight * canvasDisplayPercentage / 100

        const { ready, renderer } = this.props

        if (!ready) {
          let colorId = getRandomColor()
          return (
            <div className="loading-screen" style={{ backgroundColor: COLORS[colorId][0], color: COLORS[colorId][1] }}>
              <h1> Loading... </h1>
            </div>
          )
        }

        const canvasCls = classnames({ 'main-canvas': true, 'hidden': renderer != RENDERERS.canvas })
        const svgCls = classnames({ 'svg-canvas': true, 'hidden': renderer != RENDERERS.svg })

        return (
            <MuiThemeProvider theme={theme}>
                <div>
                    <Dropzone onDrop={this.onNewFile} multiple={false} noClick={true} noKeyboard={true}>
                        {({getRootProps, getInputProps}) => (
                            <section>
                              <div className="header">
                              
                              </div>
                              
                              <div className="content">
                                <div className="all-screen-container">

                                  <div className="all-rendering-container checkerboard-background">
                                    <a href="https://en.wikipedia.org/wiki/Piratbyrån#Kopimi" target="__blank">                                        
                                      <img className="kopimi-logo" src={assetPath("/static/images/kopimi.png")}/>
                                    </a>
                                    <div className="canvas-container" {...getRootProps()}>
                                      <div className="hidden-elements">
                                        <input {...getInputProps()} />
                                        <img ref={this.onImageRef} onLoad={this.onImageLoad} className="hidden"/>
                                        <canvas width={canvasRenderWidth} height={canvasRenderHeight} ref={this.onSecondaryCanvasRef} className="secondary-canvas hidden"></canvas>

                                        <canvas width={canvasDisplayWidth} height={canvasDisplayHeight} ref={this.onExportCanvasRef} className="export-render-canvas hidden"></canvas>
                                        <canvas width={canvasDisplayWidth} height={canvasDisplayHeight} ref={this.onExportBufferCanvasRef} className="export-buffer-canvas hidden"></canvas>
                                      </div>

                                      <div className="main-canvas-and-size-container">
                                        <div className="canvas-size-container"> {canvasRenderWidth} x {canvasRenderHeight} ({canvasDisplayWidth} x {canvasDisplayHeight} @ {canvasDisplayPercentage}%) | Aspect ratio – {canvasRatioWidth}:{canvasRatioHeight} </div>
                                        <div>
                                          <canvas 
                                            width={canvasRenderWidth}
                                            height={canvasRenderHeight}
                                            ref={this.onCanvasRef}
                                            className={canvasCls}
                                            onPointerDown={this.onCanvasPointerDown}
                                            onPointerMove={this.onCanvasPointerMove}
                                            onPointerUp={this.onCanvasPointerUp}
                                            onPointerCancel={this.onCanvasPointerUp}
                                            onLostPointerCapture={this.onCanvasPointerUp}>
                                          </canvas>                                        
                                          <svg
                                            ref={this.onSvgRef}
                                            className={svgCls}
                                            id={SVG_ID}
                                            width={canvasRenderWidth}
                                            height={canvasRenderHeight}
                                            onPointerDown={this.onCanvasPointerDown}
                                            onPointerMove={this.onCanvasPointerMove}
                                            onPointerUp={this.onCanvasPointerUp}
                                            onPointerCancel={this.onCanvasPointerUp}
                                            onLostPointerCapture={this.onCanvasPointerUp}
                                            version="1.1" 
                                            xmlns="http://www.w3.org/2000/svg"
                                            xmlnsXlink="http://www.w3.org/1999/xlink" >
                                          </svg>
                                        </div>
                                        
                                      </div>
                                    </div>
                                  </div>

                                  <ControlPanel 
                                    onDownload={this.onDownload}
                                    onAnimate={this.onAnimate.bind(this)}
                                  />
                                </div>
                              </div>
                            </section>
                    )}
                    </Dropzone>
                    <Modal
                      aria-labelledby="transition-modal-title"
                      aria-describedby="transition-modal-description"
                      open={renderingModalOpen}
                      onClose={this.onRenderingModalClose}
                      closeAfterTransition
                      BackdropComponent={Backdrop}
                      BackdropProps={{ timeout: 500 }}
                      style={{display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Fade in={renderingModalOpen}>
                        <ExportDialog onClose={this.onRenderingModalClose} currentFrame={renderingCurrentFrame} totalFrames={renderingTotalFrames} canvas={this._exportCanvas}/>
                      </Fade>
                    </Modal>

                </div>
            </MuiThemeProvider>
        )
    }
}

export default withMainContext((context, props) => ({
    // Properties
    projectionAttributes: context.projectionAttributes,
    canvasAttributes: context.canvasAttributes,
    renderOptions: context.renderOptions,
    backgroundOptions: context.backgroundOptions,
    downloadOptions: context.downloadOptions,
    animateOptions: context.animateOptions,
    layers: context.layers,
    renderer: context.renderer,
    ready: context.ready,

    // Actions
    loadLayers: context.action.loadLayers,
    updateCanvasWidth: context.action.updateCanvasWidth,
    updateCanvasHeight: context.action.updateCanvasHeight,
    updateStateObject: context.action.updateStateObject,
    parseStateForDownload: context.action.parseStateForDownload
}))(Main)