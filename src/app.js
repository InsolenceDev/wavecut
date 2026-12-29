import { SAMPLE_RATE, MAX_BYTES, clamp, clock, parseTime, trimBounds, validateClip, outputName, peaks, render, normalizeGain, encodeWav } from './audio.js'
import { shore } from './shore.js'
import { draw, drawHead, bindTimeline } from './waveform.js'

const $ = id => document.getElementById(id)
const effects = [['fadeIn', 'inValue'], ['fadeOut', 'outValue'], ['gain', 'gainValue']]
const dialog = document.querySelector('dialog')
const hint = 'Drag the yellow handles to trim. Click the waveform to seek.'
let clip, edit, envelope, cached, cursor, active, context, animation, requested = 0
let loop = false
let loading = false

function notice(message = '') {
  $('notice').hidden = !message
  $('notice').textContent = message
  if (message) $('notice').scrollIntoView({ block: 'nearest' })
}

function updateHead(frame) {
  cursor = frame
  $('position').textContent = clock(frame / clip.sampleRate)
  drawHead(cursor, clip, edit)
}

function now() {
  if (!active) return cursor
  const offset = active.offset + Math.floor((context.currentTime - active.time) * clip.sampleRate)
  const length = edit.end - edit.start
  return edit.start + (loop ? offset % length : Math.min(length, offset))
}

function stop(frame = now()) {
  requested++
  if (active) {
    active.source.onended = null
    active.source.stop()
    active.source.disconnect()
    active = null
  }
  cancelAnimationFrame(animation)
  $('play').setAttribute('aria-label', 'Play selection')
  $('play').title = 'Play selection (Space)'
  $('play').querySelector('use').setAttribute('href', '#i-play')
  updateHead(frame)
}

function processed() {
  if (!cached) cached = render(clip, edit)
  if (cached.clipped) notice('Some peaks were clipped. Lower the gain to avoid distortion.')
  return cached
}

function previewBuffer() {
  const output = processed()
  if (!output.buffer) {
    const { channels, sampleRate } = output
    const buffer = context.createBuffer(channels.length, channels[0].length, sampleRate)
    channels.forEach((samples, channel) => buffer.copyToChannel(samples, channel))
    // Seeking and pausing can reuse the same buffer. Read it back on export
    // rather than keeping a second full copy of the processed selection.
    output.buffer = buffer
    output.channels = null
  }
  return output.buffer
}

async function play() {
  if (loading) return
  if (active) return stop()
  const ticket = ++requested
  try {
    context ??= new AudioContext()
    await context.resume()
    if (ticket !== requested) return
    const buffer = previewBuffer()
    const source = context.createBufferSource()
    source.buffer = buffer
    source.loop = loop
    source.connect(context.destination)
    const offset = cursor >= edit.end ? 0 : cursor - edit.start
    const time = context.currentTime
    active = { source, offset, time }
    source.onended = () => {
      if (active?.source === source) stop(edit.start)
    }
    source.start(time, offset / buffer.sampleRate)
    $('play').setAttribute('aria-label', 'Pause playback')
    $('play').title = 'Pause playback (Space)'
    $('play').querySelector('use').setAttribute('href', '#i-pause')
    function tick() {
      updateHead(now())
      animation = requestAnimationFrame(tick)
    }
    tick()
  } catch {
    stop(edit.start)
    notice('Playback failed. Check the audio output or try a shorter file.')
  }
}

function seek(frame) {
  const resume = Boolean(active)
  stop(clamp(frame, edit.start, edit.end))
  if (resume && cursor < edit.end) play()
}

function refresh() {
  const duration = (edit.end - edit.start) / clip.sampleRate
  $('selected').textContent = clock(duration)
  for (const key of ['start', 'end']) {
    $(key).value = clock(edit[key] / clip.sampleRate)
  }
  for (const [key, label] of effects) {
    const input = $(key)
    if (key !== 'gain') {
      input.max = Math.min(3, Math.floor((edit.end - edit.start) * 100 / clip.sampleRate) / 100)
      edit[key] = Math.min(edit[key], Number(input.max))
    }
    input.value = edit[key]
    const span = Number(input.max) - Number(input.min)
    input.style.setProperty('--fill', (span ? (input.valueAsNumber - Number(input.min)) / span * 100 : 0) + '%')
    $(label).textContent = key === 'gain'
      ? (edit.gain > 0 ? '+' : '') + edit.gain + ' dB'
      : edit[key].toFixed(2) + ' s'
    input.setAttribute('aria-valuetext', $(label).textContent)
  }
  draw(clip, envelope, edit)
}

function change(key, value) {
  if (key === 'start' || key === 'end') value = clamp(value, ...trimBounds(clip, edit, key))
  if (edit[key] === value) return refresh()
  notice()
  edit[key] = value
  cached = null
  stop(edit.start)
  $('status').textContent = ''
  refresh()
}

function normalize() {
  notice()
  const result = normalizeGain(clip, edit)
  if (!result) return notice('This selection is silent. Try a different part of the recording.')
  change('gain', result.gain)
  $('status').textContent = 'Peak after gain · ' + result.level.toFixed(1) + ' dBFS'
  if (result.level > 0) notice('This selection still clips at the lowest gain. Choose a quieter source.')
}

function reset(example = false) {
  const rate = clip.sampleRate
  edit = example
    ? { start: rate * 1.5, end: rate * 10.5, fadeIn: .5, fadeOut: .75, gain: 0 }
    : { start: 0, end: clip.length, fadeIn: 0, fadeOut: 0, gain: 0 }
  cached = null
  stop(edit.start)
  refresh()
  notice()
  $('status').textContent = hint
}

function load(input, name, example = false) {
  validateClip(input)
  const data = peaks(input)
  clip = input
  envelope = data
  $('name').textContent = name
  $('name').title = name
  $('meta').textContent = [
    clock(input.duration), input.numberOfChannels === 2 ? 'Stereo' : 'Mono', '48 kHz'
  ].join(' · ')
  $('sample').hidden = !example
  $('example').hidden = example
  $('duration').textContent = clock(input.duration)
  reset(example)
}

async function openFiles(files) {
  if (loading || !files.length) return
  if (files.length > 1) return notice('Open one file at a time.')
  const file = files[0]
  if (file.size > MAX_BYTES) return notice('Choose a file up to 64 MiB.')
  if (!file.size) return notice('The file is empty. Choose another recording.')
  stop()
  loading = true
  $('open').disabled = true
  $('play').disabled = true
  $('example').disabled = true
  $('export').disabled = true
  $('status').textContent = 'Decoding audio…'
  notice()
  try {
    // A fixed working rate keeps preview timestamps and exports independent
    // of the playback device. Web Audio determines supported codecs.
    const decoder = new OfflineAudioContext(2, 1, SAMPLE_RATE)
    const audio = await decoder.decodeAudioData(await file.arrayBuffer())
    stop()
    load(audio, file.name)
  } catch (error) {
    $('status').textContent = ''
    notice(error.name === 'Error' ? error.message : 'Could not decode this file. Try a valid WAV or MP3.')
  } finally {
    loading = false
    $('open').disabled = false
    $('play').disabled = false
    $('example').disabled = false
    $('export').disabled = false
  }
}

function download() {
  notice()
  try {
    const { channels, buffer, sampleRate } = processed()
    const samples = channels ?? Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
    const wav = encodeWav({ channels: samples, sampleRate })
    const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
    const link = document.createElement('a')
    link.href = url
    link.download = outputName($('name').textContent)
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
    $('status').textContent = 'WAV prepared · ' + clock((edit.end - edit.start) / clip.sampleRate) + ' · 16-bit PCM'
  } catch {
    notice('Could not create the WAV. Try exporting a shorter selection.')
  }
}

for (const key of ['start', 'end']) {
  const field = $(key)
  field.addEventListener('focus', () => field.select())
  field.addEventListener('keydown', event => {
    if (event.key === 'Escape') field.value = clock(edit[key] / clip.sampleRate)
    if (['Enter', 'Escape'].includes(event.key)) field.blur()
  })
  field.addEventListener('change', () => {
    const time = parseTime(field.value)
    let frame = Math.round(time * clip.sampleRate)
    if (key === 'end' && clock(time) === clock(clip.duration)) frame = clip.length
    const [min, max] = trimBounds(clip, edit, key)
    if (!Number.isFinite(time) || frame < min || frame > max) {
      notice('Keep the start before the end by at least 1 ms. Enter a time inside the clip, such as 1.250 seconds.')
      field.value = clock(edit[key] / clip.sampleRate)
      return
    }
    notice()
    change(key, frame)
  })
}
for (const [key] of effects) $(key).addEventListener('input', () => change(key, $(key).valueAsNumber))
$('open').onclick = () => $('file').click()
$('file').onchange = () => {
  openFiles(Array.from($('file').files))
  $('file').value = ''
}
$('example').onclick = () => load(shore(), 'Shorebreak.wav', true)
$('export').onclick = download
$('play').onclick = play
$('restart').onclick = () => seek(edit.start)
$('loop').onclick = () => {
  const frame = now()
  loop = !loop
  $('loop').setAttribute('aria-pressed', loop)
  if (active) seek(frame)
}
$('reset').onclick = () => reset()
$('normalize').onclick = normalize
$('help').onclick = () => dialog.showModal()
document.addEventListener('keydown', event => {
  if (dialog.open || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.matches('input, textarea, [contenteditable]')) return
  if (event.code === 'Space' && !event.target.closest('button')) {
    event.preventDefault()
    if (!event.repeat) play()
  }
  if (event.key.toLowerCase() === 'l' && !event.repeat) $('loop').click()
  if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault()
    seek(now() + (event.key === 'ArrowLeft' ? -clip.sampleRate : clip.sampleRate))
  }
})
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return
  event.preventDefault()
  $('drop').hidden = false
})
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) $('drop').hidden = true
})
document.addEventListener('drop', event => {
  event.preventDefault()
  $('drop').hidden = true
  if (dialog.open) dialog.close()
  openFiles(Array.from(event.dataTransfer.files))
})

load(shore(), 'Shorebreak.wav', true)
bindTimeline({ read: () => ({ clip, edit }), redraw: () => draw(clip, envelope, edit), change, seek })
