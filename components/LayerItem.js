import React from 'react'
import { Visibility, VisibilityOff } from '@material-ui/icons'
import { GithubPicker, MaterialPicker } from 'react-color'
import Slider from '@material-ui/core/Slider'
import { colors } from '../data/Colors'
import colorParse from 'color'

const getColor = (color, opacity) => {

  // Always two hex digits for the alpha: e.g. 3% gives "07", not "7", which isn't a valid color
  return color + parseInt(255 * opacity / 100).toString(16).toUpperCase().padStart(2, '0')
}

// Drawn again only when its props change (a PureComponent): a change to one layer leaves the others' rows as they are
export default class LayerItem extends React.PureComponent {
    state = {
      colorPickerOpen: false,
      strokePickerOpen: false,
      opacity: 100,
      color: "#ffffff",
      lineWidthText: null
    }
    onColorClick = (e) => {
      this.setState({ colorPickerOpen: !this.state.colorPickerOpen })
    }
    onColorChange = (color, e) => {
      const { onColorChange } = this.props
      this.setState({ color: color.hex }, () => {
        const { color, opacity } = this.state
        if (onColorChange) onColorChange(getColor(color, opacity))
      })
    }
    onOpacityChange = (event, newValue) => {
      const { onColorChange } = this.props
      this.setState({ opacity: newValue }, () => {
        const { color, opacity } = this.state
        if (onColorChange) onColorChange(getColor(color, opacity))
      })
    }
    // Line weight is kept as text while typing so partial values like "0." or "" are allowed;
    // it is only sent upstream once it parses to a positive number.
    onLineWidthChange = (e) => {
      const { onStyleChange } = this.props
      const text = e.target.value
      this.setState({ lineWidthText: text })
      const value = parseFloat(text)
      if (onStyleChange && !isNaN(value) && value > 0) onStyleChange({ lineWidth: value })
    }
    onLineWidthBlur = () => {
      this.setState({ lineWidthText: null })
    }
    onLineStyleChange = (e) => {
      const { onStyleChange } = this.props
      if (onStyleChange) onStyleChange({ dashed: e.target.value === 'dashed' })
    }
    onVisibilityClick = (e) => {
      const { visible, onVisibilityUpdate } = this.props
      if (onVisibilityUpdate) onVisibilityUpdate(!visible)
    }
    componentWillMount() {
      if (!this.props.color) return
      const { color } = this.props
      let opacity = colorParse(color).alpha() * 100
      let hex = colorParse(color).hex()
      this.setState({
        opacity,
        color: hex
      })
    }
    render() {
        const { visible, label, color, preserveOriginalStyle, hasLines, lineWidth, dashed, onStyleChange } = this.props
        const { colorPickerOpen, opacity, lineWidthText } = this.state
        const showLineControls = hasLines && !!onStyleChange
        return (
            <div className="layer-item">
              <div className="layer-item-label">{label}</div>
              <div className="layer-item-controls">
              { showLineControls &&
                <div className="layer-item-line-controls">
                  <input
                    type="number"
                    className="layer-item-line-width"
                    title="Line weight (px)"
                    aria-label={`${label} line weight`}
                    min="0.1"
                    step="0.25"
                    value={lineWidthText !== null && lineWidthText !== undefined ? lineWidthText : (lineWidth || 0)}
                    onChange={this.onLineWidthChange}
                    onBlur={this.onLineWidthBlur}
                  />
                  <select
                    className="layer-item-line-style"
                    title="Line style"
                    aria-label={`${label} line style`}
                    value={dashed ? 'dashed' : 'solid'}
                    onChange={this.onLineStyleChange}
                  >
                    <option value="solid">Solid</option>
                    <option value="dashed">Dashed</option>
                  </select>
                </div>
              }
              { !preserveOriginalStyle && color &&
                <div className="layer-items-control-fill" onClick={this.onColorClick} style={{ backgroundColor: color }}>
                  { colorPickerOpen && <div className="color-picker-container">
                    <GithubPicker colors={colors} onChangeComplete={this.onColorChange}/>
                    <div className="color-picker-opacity-slider">
                      <Slider value={opacity} onChange={this.onOpacityChange} aria-labelledby="continuous-slider" valueLabelDisplay="auto" defaultValue={100} />
                    </div>
                  </div>}
                </div>
              }
                <div className="layer-items-controls-visibility" onClick={this.onVisibilityClick}>
                  { !visible && <VisibilityOff/> }
                  { visible && <Visibility/> }
                </div>
              </div>              
            </div>
        )
    }
}