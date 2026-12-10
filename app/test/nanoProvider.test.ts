import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensurePinnedModel, linuxNanoVariant, nanoLines } from '../src/main/asr/nanoProvider'

const chunk = { track: 'me' as const, startMs: 120_000, samples: new Float32Array(32_000) }
const word = (text: string, from: number, to: number) => ({ text, offsets: { from, to } })
const output = (text: string, words: ReturnType<typeof word>[]) => ({
  crispasr: { backend: 'cohere_v2' }, transcription: [{ text, offsets: { from: 40, to: 1450 }, words }],
})
const noProgress = () => {}
const signal = new AbortController().signal
const content = Buffer.from('verified synthetic model fixture')
const pin = { fileName: 'tiny.gguf', bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), url: 'https://model.invalid/fixed/tiny.gguf' }
const temporary: string[] = []
const workspace = async () => { const path = await mkdtemp(join(tmpdir(), 'yogurt-nano-test-')); temporary.push(path); return path }
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

describe('Nano native output', () => {
  it('retains Korean spacing and original word times on the meeting clock', () => {
    const lines = nanoLines(output('두 사람 왔어요.', [word('두', 40, 220), word('사람', 370, 610), word('왔어요.', 760, 1450)]), chunk)
    expect(lines).toEqual([{ track: 'me', startMs: 120040, endMs: 121450, text: '두 사람 왔어요.', words: [
      { text: '두', startMs: 120040, endMs: 120220 }, { text: ' 사람', startMs: 120370, endMs: 120610 }, { text: ' 왔어요.', startMs: 120760, endMs: 121450 },
    ] }])
  })
  it('keeps punctuation attached and languages without spaces intact', () => {
    const lines = nanoLines(output('你好，世界。', [word('你好', 40, 500), word('，世界。', 500, 1450)]), chunk)
    expect(lines[0].words?.map(w => w.text).join('')).toBe('你好，世界。')
  })
  it('accepts silence and refuses speech with missing or invalid timing', () => {
    expect(nanoLines({ crispasr: { backend: 'cohere_v2' }, transcription: [] }, chunk)).toEqual([])
    expect(() => nanoLines(output('두 사람', []), chunk)).toThrow(/시각/)
    expect(() => nanoLines(output('두 사람', [word('두', 40, 300), word('사람', 500, 400)]), chunk)).toThrow(/시각/)
  })
})

describe('verified Nano model cache', () => {
  it('uses an exact preseeded model offline without an extra marker', async () => {
    const directory = await workspace(), expected = join(directory, pin.fileName)
    await writeFile(expected, content)
    const offline = () => { throw new Error('offline') }
    expect(await ensurePinnedModel(directory, pin, signal, noProgress, offline)).toBe(expected)
  })
  it('resumes a cancelled transfer and publishes only the verified complete file', async () => {
    const directory = await workspace(), controller = new AbortController(), head = content.subarray(0, 11)
    const transfer = ensurePinnedModel(directory, pin, controller.signal, noProgress, async () => new Response(new ReadableStream({
      start(stream) { stream.enqueue(head) },
    }), { headers: { 'content-length': String(content.length) } }))
    await vi.waitFor(async () => {
      const [partial] = await readdir(directory)
      expect(partial).toBeTruthy()
      expect(await readFile(join(directory, partial))).toEqual(head)
    })
    controller.abort()
    await expect(transfer).rejects.toThrow()
    expect(await readdir(directory)).not.toContain(pin.fileName)
    let requested: string | null = null
    const result = await ensurePinnedModel(directory, pin, signal, noProgress, async (_url, options) => {
      requested = new Headers(options?.headers).get('range')
      return new Response(content.subarray(11), { status: 206, headers: { 'content-length': String(content.length - 11), 'content-range': 'bytes 11-' + (content.length - 1) + '/' + content.length } })
    })
    expect(requested).toBe('bytes=11-')
    expect(await readFile(result)).toEqual(content)
  })
  it('rejects an incorrect download before publication, even when its size is correct', async () => {
    const directory = await workspace()
    await expect(ensurePinnedModel(directory, pin, signal, noProgress, async () => new Response(Buffer.alloc(content.length)))).rejects.toThrow(/SHA-256/)
    expect(await readdir(directory)).not.toContain(pin.fileName)
  })
  it('shares the verified model between simultaneous jobs', async () => {
    const directory = await workspace()
    let downloads = 0
    const fetchModel = async () => { downloads++; return new Response(content) }
    const paths = await Promise.all([1, 2].map(() => ensurePinnedModel(directory, pin, signal, noProgress, fetchModel)))
    expect(paths).toEqual([join(directory, pin.fileName), join(directory, pin.fileName)])
    expect(downloads).toBe(1)
  })
})

it('selects the Gram AVX-512 variant only when every visible core supports the compiled instruction set', () => {
  const capable = 'sse4_2 avx avx2 f16c fma bmi2 avx512f avx512bw avx512cd avx512dq avx512vl avx512_vnni'
  expect(linuxNanoVariant('flags : '+capable+'\nflags : '+capable)).toBe('avx512')
  expect(linuxNanoVariant('flags : '+capable+'\nflags : avx avx2 fma')).toBe('cpu')
  expect(linuxNanoVariant('flags : '+capable.replace('avx512_vnni', ''))).toBe('cpu')
  expect(linuxNanoVariant('')).toBe('cpu')
})

describe.skipIf(process.platform === 'win32')('private Nano CLI transport', () => {
  const nativeFixture = async (dir: string, body: string) => {
    const file = join(dir, 'crispasr')
    await writeFile(file, '#!' + process.execPath + '\n' + body, { mode: 0o700 })
    return file
  }
  it('pipes one WAV without a listening port and removes its temporary transcript', async () => {
    const { createNanoCli } = await import('../src/main/asr/nanoProvider')
    const directory = await workspace()
    const model = join(directory, '모형.gguf')
    const binary = await nativeFixture(directory, `
      const fs = require('node:fs')
      const args = process.argv.slice(2)
      const arg = key => args[args.indexOf(key) + 1]
      if (args.includes('--server') || arg('--file') !== '-' || arg('--language') !== 'ko' ||
          arg('--model') !== ${JSON.stringify(model)} || arg('--transcript-mode') !== 'verbatim' ||
          !args.includes('--output-json-full') || !args.includes('--require-word-timestamps')) process.exit(23)
      const audio = fs.readFileSync(0)
      if (audio.toString('ascii', 0, 4) !== 'RIFF' || audio.readInt16LE(44) !== 16384) process.exit(24)
      fs.writeFileSync(arg('--output-file') + '.json', ${JSON.stringify(JSON.stringify(output('두 사람', [word('두', 40, 220), word('사람', 370, 1450)])))})
    `)
    const samples = new Float32Array(32_000)
    samples[0] = 0.5
    const lines = await createNanoCli({binary, model, directory, language: 'ko', signal})({...chunk, samples})
    expect(lines[0].words?.map(w => w.text)).toEqual(['두', ' 사람'])
    expect(await readdir(directory)).toEqual(['crispasr'])
  })
  it('waits for a cancelled child to exit before removing its private output', async () => {
    const { createNanoCli } = await import('../src/main/asr/nanoProvider')
    const directory = await workspace(), controller = new AbortController(), ready = join(directory, 'ready')
    const binary = await nativeFixture(directory, `
      const fs = require('node:fs')
      const args = process.argv.slice(2)
      fs.readFileSync(0)
      fs.writeFileSync(args[args.indexOf('--output-file') + 1] + '.json', 'incomplete')
      fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid))
      setInterval(() => {}, 1000)
    `)
    const job = createNanoCli({binary, model: 'unused', directory, language: 'auto', signal})(chunk, { signal: controller.signal })
    const settled = job.then(() => undefined, error => error)
    for (let i = 0; i < 120 && !(await readdir(directory)).includes('ready'); i++) await new Promise(resolve => setTimeout(resolve, 10))
    const pid = Number(await readFile(ready, 'utf8'))
    controller.abort()
    expect(await settled).toBeInstanceOf(Error)
    expect(() => process.kill(pid, 0)).toThrow()
    expect((await readdir(directory)).sort()).toEqual(['crispasr', 'ready'])
  })
})
