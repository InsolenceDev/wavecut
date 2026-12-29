# Wavecut

Trim a voice memo, loop a sound effect or fade the edges of a recording. Preview the cut and download a 48 kHz, 16-bit WAV. Audio stays in your browser.

**[Open Wavecut](https://insolencedev.github.io/wavecut/)** · [Mobile preview](docs/mobile.png) · [Audio engine](src/audio.js) · [Browser test](scripts/browser.js)

[![Wavecut showing a nine-second selection of the Shorebreak waveform, with yellow trim handles, playback controls, fades and gain](docs/preview.png)](https://insolencedev.github.io/wavecut/)

## Try a cut

Press **Play** on the built-in [synthetic surf](src/shore.js). The yellow handles select nine seconds with a half-second fade in and a 750 ms fade out. Toggle **Loop selection** to hear the seam. **Export WAV** saves `Shorebreak-cut.wav`.

1. Choose **Open audio** or drop one file onto the editor. Use a mono or stereo clip of at least 1 ms, up to 5 minutes and 64 MiB. Codec support depends on the browser.
2. Drag the handles or type exact times. The **Start** and **End** fields accept seconds (`62.35`) or a timestamp (`01:02.350`). Click the waveform to listen from a point in the selection.
3. Adjust the fades and gain. **Normalize** measures the loudest sample across both channels after the fades and adjusts gain toward −1 dBFS in 0.5 dB steps. Run it again after changing the selection or fades. The slider spans −24 to +12 dB.
4. Export the result. **Reset edits** restores the entire recording at its original level. Opening another file or reloading the tab discards unsaved edits.

### Keyboard controls

| Key | Action |
| --- | --- |
| Space | Play or pause when the timeline or page has focus |
| L | Toggle looping |
| Left or right arrow | Seek one second |
| Arrow on a focused trim handle | Move the boundary by 10 ms |
| Shift + arrow on a handle | Move it by 1 ms |
| Home or End on a handle | Move it to its nearest allowed limit in that direction |

## How it works

Web Audio decodes the complete file in memory at 48 kHz. The [timeline](src/waveform.js) draws the source from at most 8,192 peak values per clip, so dragging a handle does not rescan the recording. The [player](src/app.js) and WAV exporter share a processed selection. Both apply the same gain and linear fades. Overlapping fades multiply. A warning appears when samples exceed full scale and have to be clipped.

The [encoder](src/audio.js) adapts Jam3’s [audiobuffer-to-wav](https://github.com/Experience-Monks/audiobuffer-to-wav) for direct PCM16 writes. It interleaves channels as it writes the WAV, saving a temporary stereo array. At five minutes and 48 kHz, that array would contain 28.8 million 32-bit floats, about 110 MiB. Wavecut preserves the channel count and writes a new WAV without the original file’s metadata.

## Run locally

Use Node.js 24 and npm. The development command builds and serves the app at [localhost](http://127.0.0.1:4173/).

```sh
npm ci
npm test
npm run dev
```

To generate the static site and run the browser checks independently, use the following commands.

```sh
npm run build
npx playwright-core install chromium
npm run test:browser
```

The unit tests cover the selection math, peak normalization, WAV layout and all 65,536 signed PCM16 values. The browser test imports generated recordings, downloads the results and checks 48,000 processed samples against independently computed values. It also exercises playback, looping, invalid files, five viewport widths and automated accessibility checks.

Set `BROWSER_CHANNEL` to `msedge` or `chrome` to use an installed browser instead of Playwright’s Chromium. Set `BASE_URL` to a deployed app URL ending in `/` to check that build. Set `UPDATE_PREVIEW=1` to regenerate the desktop and mobile previews.

## Credits

Wavecut is [MIT licensed](LICENSE). See [third-party notices](THIRD_PARTY.md) for Jam3’s encoder and the locally served Space Grotesk font.
