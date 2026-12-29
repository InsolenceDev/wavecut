export const SAMPLE_RATE = 48000
export const MAX_SECONDS = 300
export const MAX_BYTES = 64 * 1024 * 1024

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

// The editor displays milliseconds. Even when two handles meet, their
// timestamps must stay distinct and usable in the text fields.
export function trimBounds(clip, edit, edge) {
  const minFrames = Math.ceil(clip.sampleRate / 1000)
  return edge === 'start' ? [0, edit.end - minFrames] : [edit.start + minFrames, clip.length]
}

// Time fields use minutes:seconds.milliseconds. Bare decimal seconds work too.
export function clock(seconds) {
  const ms = Math.round(Math.max(0, seconds) * 1000)
  const minutes = Math.floor(ms / 60000)
  const parts = [
    String(minutes).padStart(2, '0'),
    String(Math.floor(ms / 1000) % 60).padStart(2, '0'),
    String(ms % 1000).padStart(3, '0')
  ]
  return parts[0] + ':' + parts[1] + '.' + parts[2]
}

export function parseTime(input) {
  const parts = input.trim().replace(',', '.').match(/^(?:(\d{1,3}):)?(\d{1,5}(?:\.\d{1,3})?|\.\d{1,3})$/)
  if (!parts || (parts[1] && Number(parts[2]) >= 60)) return NaN
  return Number(parts[1] || 0) * 60 + Number(parts[2])
}

export function validateClip({ numberOfChannels, duration, length }) {
  if (![1, 2].includes(numberOfChannels)) throw new Error('Choose a mono or stereo recording.')
  if (!Number.isSafeInteger(length) || length < 1 || !Number.isFinite(duration) || duration < 0.001) {
    throw new Error('Choose a clip at least 1 millisecond long.')
  }
  if (duration > MAX_SECONDS) throw new Error('Choose a clip up to 5 minutes long.')
}

export function outputName(name) {
  const stem = name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim()
  return Array.from(stem || 'audio').slice(0, 90).join('') + '-cut.wav'
}

// Use one envelope for peak metering, playback and export. 'end' is exclusive.
// Short clips can have overlapping fades, in which case both apply.
function processFrames(input, { start, end, fadeIn, fadeOut, gain }, measureOnly) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start ||
      end > input.length || ![fadeIn, fadeOut, gain].every(Number.isFinite) ||
      fadeIn < 0 || fadeOut < 0 || gain < -60 || gain > 24) {
    throw new RangeError('Invalid trim or effect settings.')
  }
  const frames = end - start
  const amplitude = 10 ** (gain / 20)
  const fadeStart = Math.min(frames - 1, Math.round(input.sampleRate * fadeIn))
  const fadeEnd = Math.min(frames - 1, Math.round(input.sampleRate * fadeOut))
  const channels = []
  let peak = 0
  for (let c = 0; c < input.numberOfChannels; c++) {
    const samples = input.getChannelData(c)
    const out = measureOnly ? null : new Float32Array(frames)
    for (let i = 0; i < frames; i++) {
      const remaining = frames - i - 1
      let sample = samples[start + i] * amplitude
      if (i < fadeStart) sample *= i / fadeStart
      if (remaining < fadeEnd) sample *= remaining / fadeEnd
      peak = Math.max(peak, Math.abs(sample))
      if (out) out[i] = clamp(sample, -1, 1)
    }
    if (out) channels.push(out)
  }
  return { channels, sampleRate: input.sampleRate, peak, clipped: peak > 1 }
}

export function render(input, edit) {
  return processFrames(input, edit, false)
}

// Set the largest half-decibel gain that leaves at least 1 dB of headroom.
// Measure after fades, before gain, so applying this twice gives the same cut.
export function normalizeGain(input, edit) {
  const { peak } = processFrames(input, { ...edit, gain: 0 }, true)
  if (!peak) return null
  const level = 20 * Math.log10(peak)
  const gain = clamp(Math.floor((-1 - level) * 2) / 2, -24, 12)
  return { gain, level: level + gain }
}

// Adapted from Jam3/audiobuffer-to-wav v1.0.0, MIT, copyright 2015 Jam3.
// See licenses/audiobuffer-to-wav.txt. Only PCM16 is needed here. Interleave
// directly into the RIFF data chunk to avoid another full stereo allocation.
export function encodeWav({ channels, sampleRate }) {
  const count = channels.length
  const frames = channels[0]?.length
  if (count < 1 || count > 2 || !frames || channels.some(c => c.length !== frames) ||
      !Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 384000) {
    throw new RangeError('Expected equal-length mono or stereo samples and a sample rate.')
  }
  const blockAlign = count * 2
  const bytes = frames * blockAlign
  if (bytes > 0xffffffff - 36) throw new RangeError('Clip exceeds the WAV size limit.')
  const buffer = new ArrayBuffer(44 + bytes)
  const view = new DataView(buffer)
  function writeString(offset, value) {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + bytes, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, count, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, bytes, true)
  let offset = 44
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      // PCM16 decodes by dividing both polarities by 32768. Scale them
      // equally here and saturate +1 to preserve unedited integer samples.
      const sample = Math.round(channels[c][i] * 32768)
      view.setInt16(offset, clamp(sample, -32768, 32767), true)
      offset += 2
    }
  }
  return buffer
}

// One pass on load. Redrawing and dragging only scan these peak buckets.
export function peaks(input, limit = 8192) {
  const count = Math.min(input.length, limit)
  const result = new Float32Array(count)
  const step = input.length / count
  for (let c = 0; c < input.numberOfChannels; c++) {
    const samples = input.getChannelData(c)
    for (let bin = 0; bin < count; bin++) {
      const stop = bin + 1 === count ? input.length : Math.floor((bin + 1) * step)
      let peak = result[bin]
      for (let i = Math.floor(bin * step); i < stop; i++) {
        peak = Math.max(peak, Math.abs(samples[i]))
      }
      if (!Number.isFinite(peak)) throw new Error('This recording contains invalid samples. Try a PCM WAV.')
      result[bin] = peak
    }
  }
  return result
}
