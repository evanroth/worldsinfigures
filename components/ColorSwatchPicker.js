import React from 'react'
import { ChromePicker } from 'react-color'

const toRgbaString = ({ r, g, b, a }) => `rgba(${r}, ${g}, ${b}, ${a})`

// A round color swatch that opens a full color picker (with transparency) when clicked.
// The picker keeps its own color while dragging and only reports upstream when the drag ends,
// so the map isn't re-rendered on every mouse move.
export default class ColorSwatchPicker extends React.Component {
  state = {
    open: false,
    color: null
  }
  onSwatchClick = () => {
    this.setState({ open: !this.state.open, color: null })
  }
  onClose = () => {
    this.setState({ open: false, color: null })
  }
  onChange = (color) => {
    this.setState({ color: color.rgb })
  }
  onChangeComplete = (color) => {
    const { onChange } = this.props
    if (onChange) onChange(toRgbaString(color.rgb))
  }
  render() {
    const { color, title } = this.props
    const { open } = this.state
    const pickerColor = this.state.color || color
    return (
      <div className="color-swatch-picker">
        <div className="color-swatch" title={title} onClick={this.onSwatchClick} style={{ backgroundColor: color }}/>
        { open &&
          <div className="color-swatch-popover">
            <div className="color-swatch-cover" onClick={this.onClose}/>
            <div style={{ position: 'relative' }}>
              <ChromePicker color={pickerColor} onChange={this.onChange} onChangeComplete={this.onChangeComplete}/>
            </div>
          </div>
        }
      </div>
    )
  }
}
