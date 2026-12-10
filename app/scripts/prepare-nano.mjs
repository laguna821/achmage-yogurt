// All hosts package byte-verified upstream CLI releases. Model weights are acquired by the app on first use.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const assets = JSON.parse(await readFile(join(scripts, '../src/main/asr/nanoAssets.json'), 'utf8'))
// VS 2022 release-channel catalog package Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.
const visualCpp = {
  version: '14.44.35211',
  archive: 'Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix',
  sha256: '4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5',
  url: 'https://download.visualstudio.microsoft.com/download/pr/45d3b8dd-bced-4b37-9974-142f748d710c/4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5/Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix',
}
async function checksum(file) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}
async function archiveFor(pin, cache) {
  const target = join(cache, pin.archive)
  try { if (await checksum(target) === pin.sha256) return target }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const url = pin.url ?? 'https://github.com/CrispStrobe/CrispASR/releases/download/' + assets.version + '/' + pin.archive
  const temp = target + '.' + randomUUID() + '.part'
  try {
    const response = await fetch(url, { headers: { 'User-Agent': 'Achmage-Yogurt-build' }, signal: AbortSignal.timeout(300_000) })
    if (!response.ok || !response.body) throw new Error('Failed to fetch ' + pin.archive + ' (HTTP ' + response.status + ')')
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temp, { flags: 'wx', mode: 0o600 }))
    if (await checksum(temp) !== pin.sha256) throw new Error('Runtime archive SHA-256 mismatch: ' + pin.archive)
    await rename(temp, target)
    return target
  } finally { await rm(temp, { force: true }) }
}

function extract(archive, directory, members = []) {
  if (/\.(?:zip|vsix)$/i.test(archive) && process.platform !== 'win32') {
    execFileSync('unzip', ['-q', archive, ...members, '-d', directory])
  } else {
    // Windows' bsdtar reads ZIPs and native drive-letter paths, including from a Git Bash process.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
    execFileSync(tar, ['-xf', archive, '-C', directory, ...members])
  }
}

async function addWindowsLibraries(cache, stage, directory, files) {
  const archive = await archiveFor(visualCpp, cache)
  const members = [
    'Microsoft.VC143.CRT/msvcp140.dll', 'Microsoft.VC143.CRT/vcruntime140.dll',
    'Microsoft.VC143.CRT/vcruntime140_1.dll', 'Microsoft.VC143.OpenMP/vcomp140.dll',
  ].map(member => 'Contents/VC/Redist/MSVC/14.44.35112/x64/' + member)
  const extracted = join(stage, 'visual-cpp')
  await mkdir(extracted)
  extract(archive, extracted, members)
  for (const member of members) {
    const name = basename(member)
    const file = join(directory, name)
    await copyFile(join(extracted, member), file)
    files[name] = await checksum(file)
  }
}

export async function prepareNano(platform, arch, resources, cache) {
  const target = assets.targets[platform + '-' + arch]
  if (!target) throw new Error('Unsupported Nano runtime target: ' + platform + '/' + arch)
  await mkdir(resources, { recursive: true })
  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(join(resources, '.nano-build-'))
  const bundle = join(stage, 'nano'), destination = join(resources, 'nano')
  const manifest = { version: assets.version, platform, arch, model: assets.model, variants: {} }
  try {
    await mkdir(bundle)
    for (const [variant, pin] of Object.entries(target)) {
      const archive = await archiveFor(pin, cache)
      const extracted = join(stage, variant)
      await mkdir(extracted)
      extract(archive, extracted)
      const source = join(extracted, pin.archive.replace(/(?:\.tar\.gz|\.zip)$/, ''))
      const directory = join(bundle, variant)
      await mkdir(directory)
      const files = {}, executable = platform === 'win32' ? 'crispasr.exe' : 'crispasr'
      for (const name of (await readdir(source)).sort()) {
        if (name !== executable && name !== 'LICENSE' && name !== 'THIRD_PARTY_NOTICES.txt' &&
            !/\.(?:so(?:\.[\d.]+)?|dll|dylib)$/i.test(name)) continue
        const file = join(directory, name)
        await copyFile(join(source, name), file)
        if (name === executable && platform !== 'win32') await chmod(file, 0o755)
        files[name] = await checksum(file)
      }
      if (!files[executable] || !files.LICENSE || !files['THIRD_PARTY_NOTICES.txt']) throw new Error('Incomplete CrispASR package: ' + pin.archive)
      if (platform === 'win32') await addWindowsLibraries(cache, extracted, directory, files)
      manifest.variants[variant] = { ...pin, files }
    }
    if (platform === 'win32') {
      manifest.visualCpp = visualCpp
      await copyFile(join(scripts, 'microsoft-vc-runtime-license.rtf'), join(bundle, 'MICROSOFT-VC-RUNTIME-LICENSE.rtf'))
    }
    await copyFile(join(scripts, 'prepare-nano.apache-2.0.txt'), join(bundle, 'MODEL-LICENSE.txt'))
    await writeFile(join(bundle, 'MODEL-NOTICE.txt'), 'Cohere Transcribe 2 Nano, Cohere Labs. GGUF Q8_0 conversion by cstr. Apache License 2.0.\n' + assets.model.url + '\n')
    await writeFile(join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    const old = join(stage, 'previous')
    const hasOld = await stat(destination).then(() => true, err => { if (err.code === 'ENOENT') return false; throw err })
    if (hasOld) await rename(destination, old)
    try { await rename(bundle, destination) }
    catch (err) { if (hasOld) await rename(old, destination); throw err }
    console.log('Prepared CrispASR ' + manifest.version + ' for ' + platform + '/' + arch)
  } finally { await rm(stage, { recursive: true, force: true }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [platform = process.platform, arch = process.arch, resources = join(scripts, '../resources'), cache = join(scripts, '../.tool-staging/nano')] = process.argv.slice(2)
  await prepareNano(platform, arch, resolve(resources), resolve(cache))
}
