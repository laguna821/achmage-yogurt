import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import type { IphoneSetupLink } from '../../shared/iphoneInbox'

const LIFETIME_MS = 10 * 60_000
const DOWNLOADS = [
  ['record.shortcut', 'Achmage 녹음.shortcut'],
  ['send.shortcut', 'Yogurt로 보내기.shortcut'],
] as const

function lanHost() {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const addr of addresses ?? []) {
      if (addr.family === 'IPv4' && !addr.internal && /^(10[.]|192[.]168[.]|172[.](1[6-9]|2[0-9]|3[01])[.])/.test(addr.address)) {
        return addr.address
      }
    }
  }
  throw new Error('PC의 Wi-Fi 또는 유선 네트워크에 연결한 뒤 QR을 다시 열어 주세요.')
}

/** A short-lived download page. It serves only the bundled setup guide and signed templates. */
export async function startIphoneSetupPage(assetDir: string, host = lanHost()) {
  const setupPath = '/setup/' + randomBytes(16).toString('hex') + '/'
  const downloads = new Map<string, { bytes: Buffer; name: string }>()
  for (const [file, name] of DOWNLOADS) {
    const bytes = await readFile(join(assetDir, file)).catch(() => undefined)
    if (bytes && bytes.subarray(0, 4).toString('ascii') === 'AEA1') downloads.set(file, { bytes, name })
  }
  const installable = downloads.size === DOWNLOADS.length
  const template = await readFile(join(assetDir, 'index.html'), 'utf8')
  const page = Buffer.from(template.replace('data-installable="false"', 'data-installable="' + installable + '"'))
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'")
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    if (req.url === setupPath) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': page.length })
      res.end(req.method === 'GET' ? page : undefined)
      return
    }
    const asset = req.url?.startsWith(setupPath) ? downloads.get(req.url.slice(setupPath.length)) : undefined
    if (!asset) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/x-apple-shortcut',
      'Content-Length': asset.bytes.length,
      'Content-Disposition': "attachment; filename=\"yogurt.shortcut\"; filename*=UTF-8''" + encodeURIComponent(asset.name),
    })
    res.end(req.method === 'GET' ? asset.bytes : undefined)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('QR 안내 주소를 열지 못했습니다.')
  }
  const close = () => {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
  }
  const timer = setTimeout(close, LIFETIME_MS)
  timer.unref()
  const link: IphoneSetupLink = {
    url: 'http://' + host + ':' + address.port + setupPath,
    expiresAt: Date.now() + LIFETIME_MS,
    installable,
  }
  return { link, close }
}
