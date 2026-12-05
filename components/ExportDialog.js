import React from 'react'

// Largest width of the preview, in pixels: it is shown at half the dialog's width
const PREVIEW_WIDTH = 960

// Progress of an animation export, with a preview of the frame just drawn. The preview is copied from
// the export canvas, which is quick; encoding the frame as an image for it took longer than drawing
// the frame.
export default class ExportDialog extends React.Component {
    preview = React.createRef()

    componentDidMount() {
        this.drawPreview()
    }
    componentDidUpdate() {
        this.drawPreview()
    }

    drawPreview() {
        const { canvas } = this.props
        const preview = this.preview.current
        if (!canvas || !preview || !canvas.width || !canvas.height) return
        const width = Math.min(PREVIEW_WIDTH, canvas.width)
        const height = Math.max(1, Math.round(width * canvas.height / canvas.width))
        if (preview.width != width || preview.height != height) {
            preview.width = width
            preview.height = height
        }
        const ctx = preview.getContext('2d')
        ctx.clearRect(0, 0, width, height)
        ctx.drawImage(canvas, 0, 0, width, height)
    }

    render() {
        const { currentFrame, totalFrames } = this.props
        const isZipping = (currentFrame >= totalFrames)
        return (
          <div className="export-modal-container">
            <div>
              { !isZipping &&
                <h1> Rendering: {parseInt(currentFrame / totalFrames * 100)}% ({currentFrame} / {totalFrames}) </h1>
              }
              { isZipping &&
                <h1> Archiving... Please wait for the browser download dialog without closing this page. </h1>
              }
            </div>
            <div>
              <canvas ref={this.preview} style={{width: '50%', height: 'auto'}}/>
            </div>
          </div>
        )
    }
}
