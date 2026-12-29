import { SAMPLE_RATE } from './audio.js'

// A repeatable, entirely synthetic patch of breaking surf. No audio assets,
// external requests or permissions. A broad swell carries faster foamy bursts.
export function shore() {
  const length = SAMPLE_RATE * 12
  const waves = [
    [0.20, 0.32, 0.14], [0.84, 0.66, 0.41], [1.72, 0.26, 0.17],
    [2.31, 0.28, 0.44], [2.81, 0.57, 0.94], [3.80, 0.33, 0.38],
    [4.59, 0.52, 0.25], [5.41, 0.31, 0.60], [5.73, 0.76, 0.60],
    [6.80, 0.31, 0.22], [7.43, 0.19, 0.42], [7.98, 0.53, 0.82],
    [8.74, 0.80, 0.52], [9.81, 0.25, 0.33], [10.60, 0.39, 0.16],
    [11.24, 0.28, 0.59], [11.60, 0.64, 0.42]
  ]
  const channels = [0, 1].map(channel => {
    const data = new Float32Array(length)
    let state = channel + 618
    function noise() {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return state / 2147483648 - 1
    }
    let bass = 0, foam = 0, gust = 0, swell = 0
    for (let i = 0; i < length; i++) {
      if (i % 96 === 0) {
        const t = i / SAMPLE_RATE - channel * 0.04
        swell = 0.026
        for (const [start, width, volume] of waves) {
          const delta = (t - start) / width
          swell += volume * Math.exp(-(delta ** 2) * (delta < 0 ? 6 : 1.1))
        }
        gust = gust * 0.92 + noise() * 0.08
      }
      bass += (noise() - bass) * 0.024
      foam += (noise() - foam) * 0.22
      data[i] = (bass * 2.25 + foam * 0.60) * swell * (0.98 + gust)
    }
    return data
  })
  return {
    numberOfChannels: channels.length, sampleRate: SAMPLE_RATE, length,
    duration: length / SAMPLE_RATE, getChannelData: i => channels[i]
  }
}
