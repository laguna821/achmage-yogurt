// Verify the final native installer using the public Korean fixture and an isolated profile.
// node app/scripts/packaged-nano-smoke.mjs <installer> <new QA directory>
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { closeSync, createReadStream, existsSync, openSync } from 'node:fs'
import { chmod, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { extractFile } from '@electron/asar'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [assetArg, stateArg] = process.argv.slice(2)
if (!assetArg || !stateArg) throw new Error('Pass the native installer file and a fresh QA output directory.')
const asset = resolve(assetArg), state = resolve(stateArg), profile = join(state, 'profile')
if (!existsSync(asset) || existsSync(profile)) throw new Error('Use an existing native installer and a new QA profile.')
const loadJson = async path => JSON.parse(await readFile(path, 'utf8'))
const source = await loadJson(join(appDir, 'package.json'))
const pins = await loadJson(join(appDir, 'src/main/asr/nanoAssets.json'))
const fixture = join(appDir, 'e2e/fixtures/nano-ko.flac')
const model = join(profile, 'models', pins.model.fileName)
const git = (...args) => execFileSync('git', args, { cwd: dirname(appDir), encoding: 'utf8' }).trim()
const sourceCommit = git('rev-parse', 'HEAD')
if (process.env.GITHUB_SHA) assert.equal(sourceCommit, process.env.GITHUB_SHA)
// Bundling can regenerate per-platform third-party license files in an otherwise clean checkout.
const sourceWorktreeDirty = Boolean(git('status', '--porcelain', '--', '.', ':(exclude)app/resources/licenses/runtime-tools/**'))
const report = { version: source.version, sourceCommit, sourceWorktreeDirty, platform: process.platform,
  arch: process.arch, asset: basename(asset), runtimeVersion: pins.version }
await mkdir(profile, { recursive: true, mode: 0o700 })
// No settings or model are seeded. The first launch exercises normal profile defaults.
assert.ok(!existsSync(model), 'profile must not have a preloaded Nano model')

async function sha(file) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}

async function install() {
  const target = join(state, 'install')
  await mkdir(target)
  if (process.platform === 'linux') {
    assert.match(basename(asset), /\.AppImage$/)
    await chmod(asset, 0o755)
    execFileSync(asset, ['--appimage-extract'], { cwd: target, stdio: ['ignore', 'ignore', 'inherit'] })
    const dir = join(target, 'squashfs-root')
    return { executable: join(dir, 'achmage-yogurt'), resources: join(dir, 'resources') }
  }
  if (process.platform === 'darwin') {
    assert.match(basename(asset), /\.zip$/)
    execFileSync('ditto', ['-x', '-k', asset, target])
    const dir = join(target, 'Achmage Yogurt.app', 'Contents')
    return { executable: join(dir, 'MacOS', 'Achmage Yogurt'), resources: join(dir, 'Resources') }
  }
  assert.equal(process.platform, 'win32')
  assert.match(basename(asset), /\.exe$/)
  // NSIS requires the unquoted /D=... override to be the final portion of the command line.
  execFileSync(asset, ['/S', '/D=' + target], { windowsVerbatimArguments: true, timeout: 8 * 60_000 })
  return { executable: join(target, 'Achmage Yogurt.exe'), resources: join(target, 'resources') }
}

async function openWindow(executable, proxy, label) {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  const args = ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port]
  if (process.platform === 'linux') args.push('--ozone-platform=x11')
  const env = { ...process.env, YOGURT_FAKE: '0', YOGURT_BACKGROUND: '0', YOGURT_USER_DATA: profile,
    YOGURT_SYSTEM_LANGUAGES: 'ko-KR' }
  if (proxy) {
    args.push('--proxy-server=' + proxy)
    for (const name of ['http_proxy', 'https_proxy', 'all_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) env[name] = proxy
    env.NO_PROXY = env.no_proxy = '127.0.0.1,localhost,::1'
    env.NODE_USE_ENV_PROXY = '1'
  }
  const fd = openSync(join(state, label + '.log'), 'a', 0o600)
  let child
  try { child = spawn(executable, args, { env, stdio: ['ignore', fd, fd] }) } finally { closeSync(fd) }
  const exit = new Promise(resolve => {
    child.once('error', error => resolve({ error }))
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  let browser, page
  async function close() {
    if (page && child.exitCode === null && child.signalCode === null) {
      await page.evaluate(() => { void window.yogurt.settings.quit() }).catch(() => {})
    } else if (!page && child.pid && child.exitCode === null) child.kill()
    const stopped = await Promise.race([exit, delay(15_000, { timeout: true }, { ref: false })])
    await browser?.close().catch(() => {})
    if (stopped.timeout) { child.kill(); throw new Error('Test app did not quit normally') }
    if (stopped.error) throw stopped.error
    assert.equal(stopped.code, 0, 'packaged app exit code')
  }
  try {
    const endpoint = 'http://127.0.0.1:' + port
    let devtools = false
    for (let attempt = 0; attempt < 120 && !devtools; attempt++) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) throw new Error('Packaged app exited before the window opened')
      try { devtools = (await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1000) })).ok } catch {}
      if (!devtools) await delay(250)
    }
    assert.ok(devtools, 'packaged renderer debugging endpoint')
    browser = await chromium.connectOverCDP(endpoint)
    const context = browser.contexts()[0]
    // Widget and permission windows may attach to CDP before the main renderer.
    await expect.poll(() => {
      page = context.pages().find(candidate => {
        try {
          const url = new URL(candidate.url())
          return url.protocol === 'file:' && url.pathname.endsWith('/index.html') && !url.hash
        } catch { return false }
      })
      return Boolean(page)
    }, { timeout: 30_000, message: 'the packaged main window opened' }).toBe(true)
    await page.waitForFunction(() => Boolean(window.yogurt))
    if (proxy) await context.setOffline(true)
    await expect.poll(async () => {
      if (await page.getByTestId('intro-next').isVisible()) await page.getByTestId('intro-next').click()
      if (await page.getByTestId('step-later').isVisible()) await page.getByTestId('step-later').click()
      const error = page.getByTestId('setup-error')
      if (await error.isVisible()) throw new Error('App setup: ' + await error.textContent())
      return page.getByTestId('import-files').isVisible()
    }, { timeout: 12 * 60_000, intervals: [300, 800, 1500] }).toBe(true)
    return { page, close }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}

async function importFile(page, title, expectedStage) {
  await page.getByTestId('import-files').click()
  const drop = page.locator('.import-drop')
  await drop.scrollIntoViewIfNeeded()
  const box = await drop.boundingBox()
  assert.ok(box, 'visible import drop target')
  const cdp = await page.context().newCDPSession(page)
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: box.x + box.width / 2, y: box.y + box.height / 2,
        data: { items: [], files: [fixture], dragOperationsMask: 1 } })
    }
  } finally { await cdp.detach() }
  await expect(drop.locator('li')).toContainText(basename(fixture))
  await page.getByLabel('가져올 기록 제목').fill(title)
  await page.getByTestId('import-start').click()
  let job
  await expect.poll(async () => {
    job = await page.evaluate(async title => (await window.yogurt.imports.list()).find(row => row.title === title), title)
    return job && ['done', 'failed', 'cancelled', 'interrupted'].includes(job.stage)
  }, { timeout: 15 * 60_000, intervals: [300, 1000, 2000] }).toBe(true)
  assert.equal(job.stage, expectedStage, job.errorDetail || job.message)
  return job
}

async function readRecord(page, job, resources) {
  const base = join(profile, 'meetings', job.meetingId, 'audio-pipeline')
  const result = await loadJson(join(base, 'result.json'))
  assert.equal(result.complete, true)
  assert.equal(result.engine, 'nano')
  assert.equal(result.modelSha256, pins.model.sha256)
  assert.equal(result.runtimeVersion.replace(/^v/, ''), pins.version.replace(/^v/, ''))
  assert.match(result.run, /^[a-f0-9]{64}$/)
  const tracks = join(base, 'nano', result.run, 'them')
  const features = join(tracks, 'speaker-features-v1.npz')
  const python = join(resources, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  const cache = [
    'import json, numpy as np, sys',
    'with np.load(sys.argv[1], allow_pickle=False) as d:',
    ' v, bounds = d["vectors"], d["bounds"]',
    ' assert int(d["version"]) == 1 and v.ndim == 2 and v.shape[0] > 0 and v.shape[1] > 0',
    ' assert bounds.shape == (v.shape[0], 2) and np.isfinite(v).all()',
    ' print(json.dumps({"rows": v.shape[0], "dimensions": v.shape[1]}))',
  ].join('\n')
  const speakerFeatures = JSON.parse(execFileSync(python, ['-I', '-c', cache, features], { encoding: 'utf8', timeout: 30_000 }))
  const parts = (await readdir(tracks)).filter(name => /^\d{6}\.json$/.test(name)).sort()
  const words = (await Promise.all(parts.map(name => loadJson(join(tracks, name))))).flat(2).flatMap(line => line.words ?? [])
  assert.ok(words.length >= 3, 'at least three words with native timestamps')
  for (const word of words) {
    assert.ok(word.text.trim() && Number.isFinite(word.startMs) && Number.isFinite(word.endMs))
    assert.ok(word.startMs >= 0 && word.endMs >= word.startMs && word.endMs <= 7_250)
  }
  assert.ok(new Set(words.map(word => word.startMs)).size >= 3, 'distinct word starts')
  assert.ok(words.some(word => word.endMs > word.startMs), 'positive word duration')
  const text = words.map(word => word.text).join(' ')
  const sourceWords = ['식물', '태양', '광합성', '음식', '그늘', '제공']
  assert.ok(sourceWords.filter(word => text.includes(word)).length >= 3, 'recognized several reference words in Korean: ' + text)
  await page.getByRole('button', { name: /가져오기 작업/ }).first().click()
  const row = page.locator('.import-job-list article').filter({ hasText: job.title })
  await row.getByRole('button', { name: '기록 열기' }).click()
  await page.getByTestId('note-transcript-toggle').click()
  const panel = page.getByTestId('transcript-panel')
  await expect(panel).toBeVisible()
  const korean = words.map(w => w.text.replace(/[^가-힣]/g, '')).filter(w => w.length >= 2)
  await expect.poll(async () => {
    const shown = (await panel.innerText()).replace(/\s/g, '')
    return korean.some(word => shown.includes(word))
  }, { message: 'the transcript window shows recognized words' }).toBe(true)
  return { engine: result.engine, run: result.run, modelSha256: result.modelSha256,
    runtimeVersion: result.runtimeVersion, speakerFeatures, words: words.length, firstMs: words[0].startMs, lastMs: words.at(-1).endMs }
}

const blocked = []
const proxy = httpServer((req, res) => { blocked.push(req.url); res.writeHead(403); res.end() })
proxy.on('connect', (req, socket) => {
  blocked.push(req.url)
  socket.end('HTTP/1.1 403 Offline test\r\nConnection: close\r\n\r\n')
})
let window
try {
  const { executable, resources } = await install()
  const bundled = JSON.parse(extractFile(join(resources, 'app.asar'), 'package.json'))
  assert.equal(bundled.version, source.version)
  const mainEntry = join('out', 'main', 'index.js')
  assert.ok(extractFile(join(resources, 'app.asar'), mainEntry).equals(await readFile(join(appDir, mainEntry))),
    'installed app contains the compiled source being released')
  for (const script of ['analyze.py', 'speaker_cache.py']) {
    assert.equal(await sha(join(resources, 'audio', script)), await sha(join(appDir, 'resources', 'audio', script)), 'packaged ' + script)
  }
  const manifest = await loadJson(join(resources, 'nano/manifest.json'))
  assert.equal(manifest.version, pins.version)
  assert.equal(manifest.platform, process.platform)
  assert.equal(manifest.arch, process.arch)
  assert.equal(manifest.model.sha256, pins.model.sha256)
  if (process.platform === 'win32') {
    // Hosted runners also have a global VC runtime. Verify the files deployed beside the CLI.
    const libraries = {
      'msvcp140.dll': '0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9',
      'vcruntime140.dll': 'd5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066',
      'vcruntime140_1.dll': '1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f',
      'vcomp140.dll': '55aba23cdcd6484fbb06f4155b8ca75adfce7a881f10afd0c49457165e677164',
    }
    for (const [name, expected] of Object.entries(libraries)) {
      assert.equal(manifest.variants.cpu.files[name], expected, 'packaged manifest: ' + name)
      assert.equal(await sha(join(resources, 'nano', 'cpu', name)), expected, 'installed ' + name)
    }
    assert.equal(await sha(join(resources, 'nano', 'MICROSOFT-VC-RUNTIME-LICENSE.rtf')), '8099dc3cf9502c335da829e5c755948a12e3e6de490eb492a99deb673d883d8b')
    report.visualCpp = manifest.visualCpp.version
  }
  const portableNode = join(resources, 'tools', process.platform === 'win32' ? 'node.exe' : 'node')
  const toolsManifest = await loadJson(join(resources, 'tools/manifest.json'))
  assert.equal(await sha(portableNode), toolsManifest.records.find(row => row.name === 'node').sha256)
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    const probe = join(resources, 'tools/ffprobe')
    assert.equal(await sha(probe), 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64')
    assert.match(execFileSync(probe, ['-version'], { encoding: 'utf8' }), /^ffprobe version /)
  }
  report.bundledNode = execFileSync(portableNode, ['--version'], { encoding: 'utf8' }).trim()
  assert.match(report.bundledNode, /^v24\./)
  report.sha256 = await sha(asset)
  report.fixtureSha256 = await sha(fixture)
  window = await openWindow(executable, null, 'online')
  const first = await importFile(window.page, 'Nano 온라인 전사', 'done')
  report.online = await readRecord(window.page, first, resources)
  await window.close()
  window = undefined
  assert.equal(await sha(model), pins.model.sha256)
  const original = await stat(model)
  assert.equal(original.size, pins.model.bytes)
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const proxyUrl = 'http://127.0.0.1:' + proxy.address().port
  // A cold attempt with a missing model proves that the packaged main-process downloader
  // cannot reach its real origin. Renderer-only offline emulation would not show this.
  const saved = join(state, 'verified-nano.gguf')
  await rename(model, saved)
  try {
    window = await openWindow(executable, proxyUrl, 'offline-control')
    await importFile(window.page, 'Nano 네트워크 차단 확인', 'failed')
    assert.ok(blocked.some(host => host.includes(new URL(pins.model.url).hostname)), 'model origin reached the rejecting proxy')
    assert.ok(!existsSync(model), 'no model downloaded through blocked network')
    await window.close()
    window = undefined
  } finally { await rename(saved, model) }
  const attempts = blocked.length
  window = await openWindow(executable, proxyUrl, 'offline')
  const second = await importFile(window.page, 'Nano 오프라인 전사', 'done')
  assert.notEqual(first.meetingId, second.meetingId)
  report.offline = await readRecord(window.page, second, resources)
  assert.equal((await stat(model)).mtimeMs, original.mtimeMs, 'cached model was reused without rewriting')
  assert.ok(!blocked.slice(attempts).some(host => host.includes(new URL(pins.model.url).hostname)), 'cached ASR made no model request')
  report.offlineModelDownloadRejected = true
  report.cacheReusedAfterRestart = true
  await window.close()
  window = undefined
  await writeFile(join(state, 'nano-smoke.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
} finally {
  if (window) await window.close().catch(error => console.error(error.message))
  proxy.closeAllConnections()
  if (proxy.listening) await new Promise(resolve => proxy.close(resolve))
}
