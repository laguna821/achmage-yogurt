import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as catalog from '../src/main/catalog'
import bundled from '../../catalog/catalog.json'
import licenses from '../../catalog/licenses.json'
import nano from '../src/main/asr/nanoAssets.json'

describe('the catalog', () => {
  it('is the one in this build: nothing is fetched at launch (new models come with app updates)', () => {
    expect(Object.keys(catalog).sort()).toEqual(['loadCatalog'])
    const cat = catalog.loadCatalog({ bundled, licenses })
    expect(cat.models).toHaveLength(bundled.models.length)
    expect(cat.asr.length).toBeGreaterThan(0)
  })
  it('a broken bundled catalog is a clear error', () => {
    expect(() => catalog.loadCatalog({ bundled: { version: 1, models: [] }, licenses })).toThrow(/Bundled catalog is invalid/)
  })
})

/** every file under a folder */
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]))

describe('network access remains explicit', () => {
  it('pins the only first-use Nano model acquisition to the reviewed Hugging Face revision', () => {
    expect(nano.model.url).toBe('https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/e6ea048e799a67d0d41085ccb48d72f34a6aaecb/cohere-transcribe-2-nano-q8_0.gguf')
    expect(nano.model.sha256).toBe('190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037')
    expect(nano.model.bytes).toBe(504498240)
  })
  it('keeps Plaud connector endpoints on its official HTTPS origin and the local OAuth callback', () => {
    const src = join(__dirname, '../src/main/plaud')
    const sources = ['connector.ts', 'index.ts'].map(file => readFileSync(join(src, file), 'utf8')).join('\n')
    const origins = [...sources.matchAll(/https?:\/\/[-.\w]+/g)].map(match => match[0])
    expect([...new Set(origins)].sort()).toEqual(['http://127.0.0.1', 'https://mcp.plaud.ai'])
  })
  it('limits network access to reviewed model downloads, local services and explicit source connections', () => {
    const src = join(__dirname, '../src')
    const allowed = new Set(['main/downloader.ts', 'main/asr/server.ts', 'main/asr/transcribe.ts',
      'main/organizer/gmail.ts', 'main/organizer/publicWeb.ts', 'main/plaud/connector.ts', 'main/plaud/index.ts'])
    const network = /(?<![.\w]|async )fetch\(|(\?\?|=)\s*fetch\b|\bfetcher\(|net\.request|from 'node:https?'|require\('https?'\)|new (WebSocket|StreamableHTTPClientTransport)|XMLHttpRequest|raw\.githubusercontent/
    const unreviewed = files(src).filter(f => /\.(ts|tsx)$/.test(f)).flatMap(file => {
      const name = file.slice(src.length + 1).replaceAll('\\', '/')
      let source = readFileSync(file, 'utf8')
      if (name === 'main/iphone/setupPage.ts') {
        // This opt-in local server serves only the packaged iPhone guide and shortcuts over LAN.
        source = source.replace("import { createServer } from 'node:http'", '')
      }
      // The home pager calls its own IPC method named fetch.
      return name !== 'renderer/src/paging.ts' && !allowed.has(name) && network.test(source) ? [name] : []
    })
    expect(unreviewed).toEqual([])
  })
})
