import { clock, trimBounds } from './audio.js'

const timeline = document.querySelector('#timeline')
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const head = document.querySelector('#playhead')
const handles = [document.querySelector('#left'), document.querySelector('#right')]

function handlePosition(handle, value, min, max, clip) {
  handle.style.left = (100 * value / clip.length) + '%'
  handle.setAttribute('aria-valuemin', min / clip.sampleRate)
  handle.setAttribute('aria-valuemax', max / clip.sampleRate)
  handle.setAttribute('aria-valuenow', value / clip.sampleRate)
  handle.setAttribute('aria-valuetext', clock(value / clip.sampleRate))
}

export function drawHead(offset, clip, edit) {
  head.hidden = offset <= edit.start || offset >= edit.end
  head.style.left = (100 * offset / clip.length) + '%'
}

function drawRuler(width, height, top, duration) {
  const steps = Math.max(1, Math.floor(width / 86))
  const intervals = [.001, .005, .01, .05, .1, .25, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  const major = intervals.find(value => duration / value <= steps) || 300
  const digits = major >= 1 ? 0 : major >= 0.1 && major !== .25 ? 1 : major >= .01 ? 2 : 3
  ctx.font = '500 12px "Space Grotesk", sans-serif'
  for (let i = 0; i * major <= duration * 5 + 1e-7; i++) {
    const t = i * major / 5
    const x = Math.round(width * t / duration)
    const large = i % 5 === 0
    ctx.fillStyle = large ? '#948bbf' : '#645b95'
    ctx.fillRect(x, top - (large ? 10 : 5), 1, large ? 10 : 5)
    if (!large) continue
    ctx.fillStyle = '#d5cfee'
    ctx.textAlign = i === 0 ? 'left' : x >= width - 27 ? 'right' : 'center'
    ctx.fillText(clock(t).slice(0, digits ? 6 + digits : 5), x, 24)
    ctx.fillStyle = '#edeaff24'
    ctx.fillRect(x, top, 1, height - top)
  }
}

export function draw(clip, peaks, edit) {
  if (!clip) return
  const width = timeline.clientWidth
  const height = timeline.clientHeight
  const top = parseInt(getComputedStyle(timeline).getPropertyValue('--ruler'), 10)
  const ratio = Math.min(3, window.devicePixelRatio || 1)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  ctx.scale(ratio, ratio)
  const start = width * edit.start / clip.length
  const end = width * edit.end / clip.length
  const amplitude = (height - top) / 2
  const middle = top + amplitude
  handlePosition(handles[0], edit.start, ...trimBounds(clip, edit, 'start'), clip)
  handlePosition(handles[1], edit.end, ...trimBounds(clip, edit, 'end'), clip)
  timeline.classList.toggle('close', end - start < 36)

  ctx.fillStyle = '#453496'
  ctx.fillRect(start, top, end - start, height - top)
  drawRuler(width, height, top, clip.duration)
  const bars = Math.floor(width / (width > 500 ? 3.6 : 2.7)) || 1
  const stride = width / bars
  const max = Math.max(.001, ...peaks)
  ctx.lineWidth = Math.max(1, stride * .66)
  ctx.lineCap = 'round'
  ctx.fillStyle = '#9388d0'
  ctx.fillRect(0, middle, width, 1)
  for (let i = 0; i < bars; i++) {
    const x = (i + .5) * stride
    let peak = 0
    for (let bin = Math.floor(i * peaks.length / bars); bin < (i + 1) * peaks.length / bars; bin++) {
      peak = Math.max(peak, peaks[bin])
    }
    ctx.strokeStyle = x >= start && x <= end ? '#d7caff' : '#7d72b6'
    const size = Math.max(.5, peak / max * (amplitude - 10))
    ctx.beginPath()
    ctx.moveTo(x, middle - size)
    ctx.lineTo(x, middle + size)
    ctx.stroke()
  }
  // Overlay the applied fade shape without hiding the original samples.
  for (const [edge, direction, seconds] of [[start, 1, edit.fadeIn], [end, -1, edit.fadeOut]]) {
    if (!seconds) continue
    const inner = edge + direction * Math.min(end - start, width * seconds / clip.duration)
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(inner, top)
    ctx.lineTo(edge, middle)
    ctx.lineTo(inner, height)
    ctx.strokeStyle = '#fffad0'
    ctx.stroke()
    ctx.lineTo(edge, height)
    ctx.lineTo(edge, top)
    ctx.fillStyle = '#160b4f6e'
    ctx.fill()
  }
}

export function bindTimeline({ read, redraw, change, seek }) {
  new ResizeObserver(redraw).observe(timeline)
  document.fonts.ready.then(redraw)
  let drag
  const frameAt = event => {
    const { clip } = read()
    const box = timeline.getBoundingClientRect()
    // Pointer capture can move past either edge. Apply the grab offset before
    // change() clamps the handle position. A plain seek has its own bounds.
    return Math.round((event.clientX - box.left) / box.width * clip.length)
  }
  timeline.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return
    const index = handles.indexOf(event.target)
    if (index === -1) {
      seek(frameAt(event))
      return
    }
    const key = index === 0 ? 'start' : 'end'
    drag = { key, delta: read().edit[key] - frameAt(event), id: event.pointerId }
    event.target.setPointerCapture(event.pointerId)
    event.target.focus({ preventScroll: true })
  })
  timeline.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) change(drag.key, frameAt(event) + drag.delta)
  })
  timeline.addEventListener('lostpointercapture', () => { drag = null })
  for (const [index, handle] of handles.entries()) {
    handle.addEventListener('keydown', event => {
      const key = index === 0 ? 'start' : 'end'
      const { clip, edit } = read()
      const step = Math.round(clip.sampleRate * (event.shiftKey ? .001 : .01))
      const choices = {
        ArrowLeft: edit[key] - step, ArrowRight: edit[key] + step,
        ArrowDown: edit[key] - step, ArrowUp: edit[key] + step,
        Home: 0, End: clip.length
      }
      if (!Object.hasOwn(choices, event.key)) return
      event.preventDefault()
      event.stopPropagation()
      change(key, choices[event.key])
    })
  }
}
