// Distro Node binaries can depend on versioned libraries unavailable on another Linux machine.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const version = 'v24.24.0'
const release = 'https://nodejs.org/dist/' + version
const sumsDigest = 'b32739fdcdf461db1b6a446350f9fbc8fe147e65bc38976015c6553181de21cb'

async function fileHash(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function fetchOk(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not fetch ' + url + ' (' + response.status + ')')
  return response
}

export async function prepareBundledNode(root) {
  const win = process.platform === 'win32'
  const name = 'node-' + version + '-' + (win ? 'win' : process.platform) + '-' + (process.arch === 'ia32' ? 'x86' : process.arch)
  const archive = name + (win ? '.zip' : process.platform === 'linux' ? '.tar.xz' : '.tar.gz')
  const staging = join(root, '.tool-staging', 'portable-node')
  const tools = join(root, 'resources', 'tools')
  const licenses = join(root, 'resources', 'licenses', 'runtime-tools')
  await Promise.all([staging, tools, licenses].map(dir => mkdir(dir, { recursive: true })))
  const sumsFile = join(staging, 'SHASUMS256-' + version + '.txt')
  const matches = async (file, digest) => {
    try { return await fileHash(file) === digest } catch (err) { if (err.code === 'ENOENT') return false; throw err }
  }
  async function verifiedDownload(url, path, digest) {
    if (await matches(path, digest)) return
    const temp = path + '.' + process.pid + '.part'
    try {
      const response = await fetchOk(url)
      await pipeline(response.body, createWriteStream(temp, { flags: 'wx' }))
      if (!await matches(temp, digest)) throw new Error('Node.js release checksum mismatch for ' + url)
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  }
  await verifiedDownload(release + '/SHASUMS256.txt', sumsFile, sumsDigest)
  const sums = await readFile(sumsFile, 'utf8')
  const checksum = sums.split('\n').map(line => line.trim().split(/\s+/)).find(([, file]) => file === archive)?.[0]
  if (!/^[a-f0-9]{64}$/.test(checksum ?? '')) throw new Error('No official Node archive for ' + archive)
  const source = release + '/' + archive
  const local = join(staging, archive)
  await verifiedDownload(source, local, checksum)
  const runtime = win ? 'node.exe' : 'bin/node'
  // macOS and Windows ship bsdtar, which also reads the official Windows ZIP.
  const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  execFileSync(tar, ['-xf', local, '-C', staging, name + '/' + runtime, name + '/LICENSE'])
  const installed = join(tools, win ? 'node.exe' : 'node')
  const origin = join(staging, name, runtime)
  const binaryHash = await fileHash(origin)
  if (!await matches(installed, binaryHash)) await copyFile(origin, installed)
  if (!win) await chmod(installed, 0o755)
  await copyFile(join(staging, name, 'LICENSE'), join(licenses, 'NODE-LICENSE'))
  const actual = execFileSync(installed, ['--version'], { encoding: 'utf8' }).trim()
  if (actual !== version) throw new Error('Bundled Node version mismatch: ' + actual)
  return { name: 'node', source, archiveSha256: checksum, sha256: await fileHash(installed) }
}
