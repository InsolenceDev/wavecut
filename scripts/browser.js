import { chromium } from 'playwright-core'
import { AxeBuilder } from '@axe-core/playwright'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { server } from './server.js'

const rate = 48000
let browser

async function serve() {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port + '/'
}

// Independent RIFF fixture. Distinct values for each frame and each channel
// distinguish reversed channels, off-by-one cuts, clipping and silence.
function sample(i,c) { return c ? (i * 19) % 16000 - 15000 : (i * 37) % 18000 - 1500 }
function fixture(channels = 2, hz = rate, n = hz) {
  const bytes = channels * 2
  const wav = Buffer.alloc(44 + n * bytes)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8,4)
  wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16)
  wav.writeUInt16LE(1,20)
  wav.writeUInt16LE(channels,22)
  wav.writeUInt32LE(hz,24)
  wav.writeUInt32LE(hz*bytes,28)
  wav.writeUInt16LE(bytes,32)
  wav.writeUInt16LE(16,34)
  wav.write('data',36)
  wav.writeUInt32LE(n*bytes,40)
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) {
    wav.writeInt16LE(sample(i,c),44+i*bytes+c*2)
  }
  return wav
}
function checkWav(wav, channels, frames) {
  assert.equal(wav.length,44+frames*channels*2)
  assert.equal(wav.toString('ascii',0,4),'RIFF')
  assert.equal(wav.toString('ascii',8,16),'WAVEfmt ')
  assert.equal(wav.toString('ascii',36,40),'data')
  assert.equal(wav.readUInt32LE(4),wav.length-8)
  assert.equal(wav.readUInt32LE(40),wav.length-44)
  assert.equal(wav.readUInt16LE(20),1)
  assert.equal(wav.readUInt16LE(22),channels)
  assert.equal(wav.readUInt32LE(24),rate)
  assert.equal(wav.readUInt32LE(28),rate*channels*2)
  assert.equal(wav.readUInt16LE(32),channels*2)
  assert.equal(wav.readUInt16LE(34),16)
}
async function main() {
  const url = process.env.BASE_URL || await serve()
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL, headless: true })
  const context = await browser.newContext({
    acceptDownloads: true, deviceScaleFactor: process.env.UPDATE_PREVIEW ? 2 : 1
  })
  const page = await context.newPage()
  const errors = [], outbound = []
  page.setDefaultTimeout(10000)
  page.on('pageerror',e => errors.push(e.message))
  page.on('response',r => { if (r.status() >= 400) errors.push([r.status(),r.url()]) })
  page.on('request',r => {
    if (r.method() !== 'GET' || (r.url().startsWith('http') && !r.url().startsWith(url))) outbound.push(r.url())
  })
  await page.goto(url, {waitUntil:'load', timeout:40000})
  const text = selector => page.locator(selector).innerText()
  const value = selector => page.locator(selector).inputValue()
  const click = selector => page.locator(selector).click()
  const edit = async (selector,v) => {
    await page.fill(selector,v)
    await page.press(selector,'Enter')
  }
  const slider = (selector,v) => page.locator(selector).evaluate((el,v) => {
    el.value = v
    el.dispatchEvent(new Event('input',{bubbles:true}))
  },v)
  const save = async (name,channels,frames) => {
    const [download] = await Promise.all([page.waitForEvent('download'),click('#export')])
    assert.equal(download.suggestedFilename(),name)
    const wav = await readFile(await download.path())
    checkWav(wav,channels,frames)
    return wav
  }
  const upload = async (name,buffer) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),click('#open')])
    await picker.setFiles({name,mimeType:'audio/wav',buffer})
    await page.waitForFunction(name => document.querySelector('#name').textContent === name,name)
  }
  await page.waitForFunction(() => document.querySelector('#name').textContent === 'Shorebreak.wav')
  await page.evaluate(() => document.fonts.ready)
  assert.equal(await text('#selected'),'00:09.000')
  const resize = async (width,height) => {
    await page.setViewportSize({width,height})
    // Wait for the ResizeObserver to redraw the backing store, even on slow runners.
    await page.waitForFunction(width => {
      const canvas = document.querySelector('#wave')
      const ratio = Math.min(3, window.devicePixelRatio || 1)
      return innerWidth === width && canvas.width === Math.round(canvas.clientWidth * ratio)
        && canvas.height === Math.round(canvas.clientHeight * ratio)
    }, width)
  }
  for (const [width,height] of [[1360,920],[1024,768],[768,1024],[390,844],[320,650]]) {
    await resize(width,height)
    const layout = await page.evaluate(() => ({
      overflow:document.documentElement.scrollWidth - innerWidth,
      clipped:[...document.querySelectorAll('button, h1, h2, .counter, .selection, label, .effect span, .tag')]
        .filter(e => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1).map(e => e.id || e.textContent),
      waveform:document.querySelector('canvas').width
    }))
    console.log(width,layout)
    if ((width === 1360 || width === 390) && process.env.UPDATE_PREVIEW) {
      const path = width === 390 ? 'docs/mobile.png' : 'docs/preview.png'
      await page.screenshot({ path, fullPage: true })
    }
    if (width === 1360 || width === 390) {
      const checks = await new AxeBuilder({page}).analyze()
      console.log('axe',width,checks.violations.map(v => [v.id,v.nodes.map(n=>n.target)]))
      assert.equal(checks.violations.length,0)
    }
    assert.equal(layout.overflow,0)
    assert.deepEqual(layout.clipped,[])
    assert.ok(layout.waveform >= 240)
  }
  await click('#help')
  assert.equal(await page.isVisible('dialog'),true)
  await page.keyboard.press('Escape')
  await resize(1360,920)
  const shore = await save('Shorebreak-cut.wav',2,9*rate)
  assert.equal(shore.readInt16LE(44),0)
  assert.equal(shore.readInt16LE(shore.length-2),0)
  assert.ok(shore.subarray(4000,-2000).some(b => b !== 0))
  await click('#play')
  await page.waitForFunction(() => document.querySelector('#position').textContent > '00:01.575')
  await click('#play')
  const paused = await text('#position')
  await page.waitForTimeout(150)
  assert.equal(await text('#position'),paused)
  await click('#restart')
  assert.equal(await text('#position'),'00:01.500')
  await page.press('#left','ArrowRight')
  assert.equal(await value('#start'),'00:01.510')
  await page.press('#right','Shift+ArrowLeft')
  assert.equal(await value('#end'),'00:10.499')
  const handle = await page.locator('#left').boundingBox()
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2)
  await page.mouse.down()
  await page.mouse.move(handle.x+handle.width/2+90,handle.y+handle.height/2,{steps:5})
  await page.mouse.up()
  assert.ok((await value('#start')).startsWith('00:02.'))
  await page.locator('#wave').click()
  assert.equal(await text('#position'),'00:06.000')
  await page.press('#left','End')
  assert.equal(await text('#selected'),'00:00.001')
  assert.equal(await value('#start'),'00:10.498')
  await page.press('#right','Home')
  assert.equal(await value('#end'),'00:10.499')
  // Grab the outward half of each handle, then drag past the waveform.
  // The grab offset must not leave a sliver of audio trimmed at either end.
  const timeline = await page.locator('#timeline').boundingBox()
  for (const [selector, direction] of [['#left', -1], ['#right', 1]]) {
    const box = await page.locator(selector).boundingBox()
    const y = box.y + box.height / 2
    const edge = timeline.x + (direction > 0 ? timeline.width : 0)
    await page.mouse.move(box.x + box.width / 2 + direction * 8, y)
    await page.mouse.down()
    await page.mouse.move(edge + direction * 20, y, { steps: 5 })
    await page.mouse.up()
  }
  assert.deepEqual([await value('#start'), await value('#end')], ['00:00.000', '00:12.000'])
  await page.press('#left','ArrowRight')
  assert.equal(await text('#selected'),'00:11.990')
  await click('#reset')
  assert.equal(await text('#selected'),'00:12.000')
  // Exercise the file-drop path, including the smallest supported selection.
  const dropped = await page.evaluateHandle(bytes => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(bytes)], 'tiny.wav', {type:'audio/wav'}))
    return transfer
  }, [...fixture(1,rate,48)])
  await page.dispatchEvent('body', 'dragover', {dataTransfer:dropped})
  assert.equal(await page.isVisible('#drop'),true)
  await page.dispatchEvent('body', 'drop', {dataTransfer:dropped})
  await dropped.dispose()
  await page.waitForFunction(() => document.querySelector('#name').textContent === 'tiny.wav')
  assert.equal(await text('#selected'),'00:00.001')
  assert.equal(await page.isVisible('#drop'),false)
  const tiny = await save('tiny-cut.wav',1,48)
  for (let i=0; i<48; i++) assert.ok(Math.abs(tiny.readInt16LE(44+i*2)-sample(i,0))<=1)
  await upload('fixture.wav',fixture())
  assert.equal(await text('#meta'),'00:01.000 · Stereo · 48 kHz')
  await edit('#start','0.125')
  await edit('#end','00:00.625')
  await slider('#fadeIn',.10)
  await slider('#fadeOut',.05)
  await slider('#gain',-6)
  assert.equal(await text('#selected'),'00:00.500')
  await click('#loop')
  await click('#play')
  await page.waitForTimeout(850)
  assert.equal(await page.getAttribute('#play','aria-label'),'Pause playback')
  await click('#play')
  await click('#loop')
  const cut = await save('fixture-cut.wav',2,24000)
  let largestError = 0
  for (let i=0;i<24000;i++) for (let c=0;c<2;c++) {
    const expected = sample(i+6000,c)*10**(-6/20)*Math.min(1,i/4800,(23999-i)/2400)
    largestError = Math.max(largestError,Math.abs(cut.readInt16LE(44+i*4+c*2)-expected))
  }
  console.log('stereo trim, fades, gain: 48,000 samples checked. Max absolute error in PCM16 units:',largestError)
  assert.ok(largestError <= 1.1)
  await edit('#end','.001')
  assert.equal(await value('#end'),'00:00.625')
  assert.match(await text('#notice'),/start before the end/)
  await slider('#gain',12)
  const clipped = await save('fixture-cut.wav',2,24000)
  assert.match(await text('#notice'),/clipped/)
  assert.ok(clipped.includes(Buffer.from([255, 127])))
  await click('#normalize')
  assert.equal(await value('#gain'), '4.5')
  assert.match(await text('#status'), /Peak after gain/)
  assert.equal(await page.isVisible('#notice'), false)
  const normalized = await save('fixture-cut.wav', 2, 24000)
  let peak = 0
  for (let i = 44; i < normalized.length; i += 2) {
    peak = Math.max(peak, Math.abs(normalized.readInt16LE(i)))
  }
  const level = 20 * Math.log10(peak / 32768)
  assert.ok(level <= -1 && level > -1.5, 'peak outside normalization target')
  await click('#play')
  await page.waitForFunction(() => document.querySelector('#position').textContent > '00:00.160')
  const playingExport = await save('fixture-cut.wav', 2, 24000)
  assert.ok(playingExport.equals(normalized), 'preview changed the exported PCM')
  await page.setInputFiles('#file',{name:'bad.wav',mimeType:'audio/wav',buffer:Buffer.from('not audio')})
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('decode'))
  assert.equal(await text('#name'),'fixture.wav')
  await resize(390,844)
  await upload('mono.wav',fixture(1,24000))
  assert.equal(await text('#meta'),'00:01.000 · Mono · 48 kHz')
  await edit('#end','.15')
  const mono = await save('mono-cut.wav',1,7200)
  assert.ok(mono.subarray(44).some(b=>b!==0))
  await click('#play')
  await page.waitForFunction(() => document.querySelector('#play').getAttribute('aria-label') === 'Play selection')
  assert.equal(await text('#position'),'00:00.000')
  const silence = fixture(1)
  silence.fill(0, 44)
  await upload('silence.wav', silence)
  await click('#normalize')
  assert.match(await text('#notice'), /silent/)
  assert.equal(await value('#gain'), '0')
  await click('#example')
  assert.equal(await text('#name'),'Shorebreak.wav')
  assert.deepEqual(errors,[])
  assert.deepEqual(outbound,[])
  console.log('PASS',url,'Trim handles, preview, loop, keyboard, stereo and resampled mono WAVs, errors and responsive layouts.')
}
main().catch(e => { console.error(e); process.exitCode = 1 })
  .finally(async () => { await browser?.close(); if (server.listening) server.close() })
