import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SAMPLE_RATE, clock, encodeWav, normalizeGain, outputName, parseTime, peaks, render,
  trimBounds, validateClip
} from '../src/audio.js'
import { shore } from '../src/shore.js'

function source(channels, rate = 1000) {
  const data = channels.map(samples => Float32Array.from(samples))
  return {
    sampleRate: rate, length: data[0].length, duration: data[0].length / rate,
    numberOfChannels: data.length, getChannelData: c => data[c]
  }
}

const full = { start: 0, end: 5, fadeIn: 0, fadeOut: 0, gain: 0 }

test('millisecond timestamps round trip through minute boundaries', () => {
  for (const ms of [0, 1, 109, 59999, 60000, 60250, 299999, 300000]) {
    assert.equal(Math.round(parseTime(clock(ms / 1000)) * 1000), ms)
  }
  assert.equal(clock(59.9997), '01:00.000')
  assert.equal(parseTime(' 1:02,350 '), 62.35)
  assert.equal(parseTime('.125'), .125)
  assert.equal(parseTime('90'), 90)
})

test('invalid timestamps do not silently become valid selections', () => {
  for (const bad of ['', '1:60', '-1', '1s', '1e2', '2.1234', '1:3:9', 'Infinity']) {
    assert.ok(Number.isNaN(parseTime(bad)), bad)
  }
})

test('clip limits admit exactly five minutes and one millisecond', () => {
  const clip = { numberOfChannels: 2, length: 300 * SAMPLE_RATE, duration: 300 }
  assert.doesNotThrow(() => validateClip(clip))
  assert.doesNotThrow(() => validateClip(source([[1]])))
  assert.throws(() => validateClip({ ...clip, duration: 300.01 }), /5 minutes/)
  assert.throws(() => validateClip({ ...clip, numberOfChannels: 3 }), /mono or stereo/)
  assert.throws(() => validateClip({ ...clip, length: 0 }), /millisecond/)
  assert.throws(() => validateClip(source([[1]], SAMPLE_RATE)), /millisecond/)
})

test('both handles and time fields leave a full millisecond when they meet', () => {
  const clip = { sampleRate: SAMPLE_RATE, length: SAMPLE_RATE }
  const cut = { start: 0, end: SAMPLE_RATE }
  assert.deepEqual(trimBounds(clip, cut, 'start'), [0, 47952])
  assert.deepEqual(trimBounds(clip, cut, 'end'), [48, 48000])
  assert.deepEqual(trimBounds(clip, { start: 96, end: 144 }, 'start'), [0, 96])
})

test('output filename preserves a multi-dot stem and bounded Unicode text', () => {
  assert.equal(outputName('room.take.2.mp3'), 'room.take.2-cut.wav')
  assert.equal(outputName('A:B?/C.wav'), 'A-B--C-cut.wav')
  assert.equal(outputName('.wav'), 'audio-cut.wav')
  assert.equal(outputName('🌊'.repeat(100)), '🌊'.repeat(90) + '-cut.wav')
})

test('trims use an exclusive end, preserve stereo order and leave input unchanged', () => {
  const input = source([[1, .75, .5, .25, 0], [0, -.25, -.5, -.75, -1]])
  const output = render(input, { ...full, start: 1, end: 4 })
  assert.deepEqual([...output.channels[0]], [.75, .5, .25])
  assert.deepEqual([...output.channels[1]], [-.25, -.5, -.75])
  output.channels[0][0] = 0
  assert.equal(input.getChannelData(0)[1], .75)
  assert.equal(output.clipped, false)
})

test('fades taper to zero on the first and last kept frames', () => {
  const input = source([[1, 1, 1, 1, 1]])
  const result = render(input, { ...full, fadeIn: .002, fadeOut: .002 })
  assert.deepEqual([...result.channels[0]], [0, .5, 1, .5, 0])
})

test('overlapping fades multiply even when longer than the selection', () => {
  const input = source([[1, 1, 1, 1, 1]])
  const result = render(input, { ...full, fadeIn: 1, fadeOut: 1 })
  assert.deepEqual([...result.channels[0]], [0, .1875, .25, .1875, 0])
})

test('gain is applied in decibels and both polarities are limited', () => {
  const input = source([[-1, -.125, 0, .125, 1]])
  const result = render(input, { ...full, gain: 20 * Math.log10(2) })
  assert.deepEqual([...result.channels[0]], [-1, -.25, 0, .25, 1])
  assert.equal(result.clipped, true)
  const quiet = render(input, { ...full, gain: -20 })
  assert.ok(Math.abs(quiet.channels[0][0] + .1) < 1e-6)
  assert.equal(quiet.clipped, false)
})

test('normalization measures both channels after trim and fades and is repeatable', () => {
  const input = source([[1, 1, .1, .1, 1], [0, 0, -.5, -.25, 0]])
  const edit = { ...full, start: 1, fadeIn: .001, fadeOut: .001, gain: 10 }
  const result = normalizeGain(input, edit)
  assert.equal(result.gain, 5)
  assert.ok(result.level <= -1 && result.level > -1.5)
  const normalized = { ...edit, gain: result.gain }
  assert.deepEqual(normalizeGain(input, normalized), result)
  assert.equal(render(input, normalized).clipped, false)
})

test('normalization respects the gain control limits and reports silence', () => {
  assert.equal(normalizeGain(source([[0, 0, 0, 0, 0]]), full), null)
  assert.equal(normalizeGain(source([[.001, 0, 0, 0, 0]]), full).gain, 12)
  assert.equal(normalizeGain(source([[1, 0, 0, 0, 0]]), full).gain, -1)
  assert.equal(normalizeGain(source([[20, 0, 0, 0, 0]]), full).gain, -24)
})

test('invalid frame ranges, gain and fades are rejected before rendering', () => {
  const input = source([[1, 1, 1, 1, 1]])
  for (const override of [{ start: -1 }, { end: 0 }, { end: 6 }, { start: .4 },
    { fadeOut: -.1 }, { fadeIn: NaN }, { gain: Infinity }, { gain: 25 }]) {
    assert.throws(() => render(input, { ...full, ...override }), RangeError)
  }
})

test('waveform buckets include both channels and any leftover final frame', () => {
  const input = source([[.5, -.25, 0, 0, 0, 0, 0], [0, 0, 0, -.75, 0, 0, 1]])
  assert.deepEqual([...peaks(input, 3)], [.5, .75, 1])
  assert.deepEqual([...peaks(source([[0, 0, 0]]))], [0, 0, 0])
  assert.throws(() => peaks(source([[NaN]])), /invalid samples/)
})

test('PCM16 WAV headers give the correct byte lengths, rate, encoding and layout', () => {
  const result = Buffer.from(encodeWav({ channels: [[.5, 0, -.5], [-1, 1, .25]], sampleRate: 48000 }))
  assert.equal(result.length, 44 + 12)
  assert.equal(result.toString('ascii', 0, 4), 'RIFF')
  assert.equal(result.readUInt32LE(4), result.length - 8)
  assert.equal(result.toString('ascii', 8, 16), 'WAVEfmt ')
  assert.equal(result.readUInt32LE(16), 16)
  assert.equal(result.readUInt16LE(20), 1)
  assert.equal(result.readUInt16LE(22), 2)
  assert.equal(result.readUInt32LE(24), 48000)
  assert.equal(result.readUInt32LE(28), 192000)
  assert.equal(result.readUInt16LE(32), 4)
  assert.equal(result.readUInt16LE(34), 16)
  assert.equal(result.toString('ascii', 36, 40), 'data')
  assert.equal(result.readUInt32LE(40), 12)
  const words = Array.from({ length: 6 }, (_, i) => result.readInt16LE(44 + i * 2))
  assert.deepEqual(words, [16384, -32768, 0, 32767, -16384, 8192])
})

test('mono export preserves its sample rate and clamps to signed 16-bit limits', () => {
  const result = Buffer.from(encodeWav({ channels: [[-2, 0, 2]], sampleRate: 44100 }))
  assert.equal(result.readUInt16LE(22), 1)
  assert.equal(result.readUInt32LE(24), 44100)
  assert.equal(result.readUInt32LE(28), 88200)
  assert.equal(result.readUInt16LE(32), 2)
  assert.deepEqual([...result.subarray(44)], [0, 128, 0, 0, 255, 127])
})

test('every signed PCM16 sample round-trips exactly at unity gain', () => {
  const samples = Float32Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768)
  const input = source([samples], SAMPLE_RATE)
  const output = new DataView(encodeWav(render(input, { ...full, end: samples.length })))
  for (let i = 0; i < samples.length; i++) {
    assert.equal(output.getInt16(44 + 2 * i, true), i - 32768)
  }
})

test('empty, mismatched or unsupported channel layouts do not create corrupt files', () => {
  for (const channels of [[], [[]], [[0], []], [[1], [2], [3]]]) {
    assert.throws(() => encodeWav({ channels, sampleRate: 48000 }), RangeError)
  }
  assert.throws(() => encodeWav({ channels: [[1]], sampleRate: 0 }), RangeError)
})

test('the built-in example is reproducible, stereo and audible with headroom', () => {
  const a = shore(), b = shore()
  validateClip(a)
  assert.equal(a.duration, 12)
  assert.equal(a.numberOfChannels, 2)
  assert.deepEqual(a.getChannelData(0), b.getChannelData(0))
  assert.notDeepEqual(a.getChannelData(0), a.getChannelData(1))
  const peak = Math.max(...peaks(a))
  assert.ok(peak > .1 && peak < 1, 'unexpected peak: ' + peak)
})
