import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fetchResumable, realDeps, retryStalled, safeRelPath } from '../downloader'
import type { Chunk } from './chunker'
import { wavBytes, type Line, type Transcribe } from './transcribe'
import assets from './nanoAssets.json'

export const MODEL_SHA256 = assets.model.sha256
export const RUNTIME_VERSION = assets.version
type ModelPin = typeof assets.model
type Progress = (message: string) => void

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
const alignmentError = () => new Error('Nano가 원문과 일치하는 단어 시각을 반환하지 않았습니다. 해당 구간을 다시 시도하세요.')

function offsets(value: unknown, durationMs: number): [number, number] {
  if (!isObject(value)) throw alignmentError()
  const { from, to } = value
  // CrispASR rounds to 10 ms. A valid final boundary can round past the last sample.
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to < from || to > Math.ceil(durationMs / 10) * 10) throw alignmentError()
  return [from, to]
}

export function nanoLines(output: unknown, chunk: Chunk): Line[] {
  if (!isObject(output) || !isObject(output.crispasr) || output.crispasr.backend !== 'cohere_v2' || !Array.isArray(output.transcription)) {
    throw new Error('Nano 실행 결과에서 Cohere 전사를 확인하지 못했습니다.')
  }
  const result: Line[] = []
  const duration = chunk.samples.length / 16
  for (const segment of output.transcription) {
    if (!isObject(segment) || typeof segment.text !== 'string') throw alignmentError()
    const text = segment.text.trim()
    if (!text) continue
    const [start, end] = offsets(segment.offsets, duration)
    if (!Array.isArray(segment.words) || !segment.words.length) throw alignmentError()
    const words: NonNullable<Line['words']> = []
    let cursor = 0
    for (const row of segment.words) {
      if (!isObject(row) || typeof row.text !== 'string' || !row.text.trim()) throw alignmentError()
      const token = row.text.trim()
      const at = text.indexOf(token, cursor)
      if (at < 0) throw alignmentError()
      const gap = text.slice(cursor, at)
      if (/[\p{L}\p{N}]/u.test(gap)) throw alignmentError()
      const [from, to] = offsets(row.offsets, duration)
      const previous = words.at(-1)
      if (from < start || to > end || (previous && chunk.startMs + from < previous.startMs)) throw alignmentError()
      words.push({text: gap + token, startMs: chunk.startMs + from, endMs: chunk.startMs + to})
      cursor = at + token.length
    }
    const suffix = text.slice(cursor)
    if (/[\p{L}\p{N}]/u.test(suffix)) throw alignmentError()
    words[words.length - 1].text += suffix
    result.push({track: chunk.track, text, startMs: chunk.startMs + start, endMs: chunk.startMs + end, words})
  }
  return result
}

const avx512Flags = ['sse4_2', 'avx', 'avx2', 'fma', 'f16c', 'bmi2', 'avx512f', 'avx512bw', 'avx512cd', 'avx512dq', 'avx512vl', 'avx512_vnni']
export function linuxNanoVariant(cpuInfo: string): 'cpu' | 'avx512' {
  const cores = [...cpuInfo.matchAll(/^flags\s*:\s*(.+)$/gm)]
  return cores.length && cores.every(([, flags]) => {
    const available = new Set(flags.split(/\s+/))
    return avx512Flags.every(flag => available.has(flag))
  }) ? 'avx512' : 'cpu'
}

async function matchesPin(path: string, pin: ModelPin) {
  try {
    const file = await stat(path)
    return file.isFile() && file.size === pin.bytes && await realDeps.hashFile(path) === pin.sha256
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

const preparing = new Map<string, Promise<string>>()

/** One Electron main process owns each profile. Cancelling one job leaves its partial available to the next. */
export async function ensurePinnedModel(directory: string, pin: ModelPin, signal: AbortSignal, progress: Progress, fetchFn?: typeof fetch): Promise<string> {
  const path = join(directory, safeRelPath(pin.fileName))
  const prior = preparing.get(path)
  if (prior) {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      prior.catch(() => {}).then(() => { signal.removeEventListener('abort', abort); resolve() })
    })
    return ensurePinnedModel(directory, pin, signal, progress, fetchFn)
  }
  const work = (async () => {
    signal.throwIfAborted()
    await mkdir(directory, { recursive: true, mode: 0o700 })
    progress('Nano Q8 모델의 SHA-256을 확인하고 있습니다.')
    if (await matchesPin(path, pin)) { signal.throwIfAborted(); return path }
    const candidate = path + '.download'
    if (!await matchesPin(candidate, pin)) {
      let lastPercent = -1
      await retryStalled((attempt, progressed) => fetchResumable(pin.url, candidate, ({ fraction }) => {
        const percent = Math.floor(fraction * 100)
        if (percent === lastPercent) return
        lastPercent = percent
        progress('이 컴퓨터에 Nano Q8 모델을 내려받고 있습니다 · ' + percent + '%')
      }, attempt, progressed, fetchFn), { signal })
      signal.throwIfAborted()
      if (!await matchesPin(candidate, pin)) {
        await rm(candidate, { force: true })
        throw new Error('Nano 모델의 크기 또는 SHA-256이 배포 정보와 다릅니다. 모델 다운로드를 다시 시도하세요.')
      }
    }
    signal.throwIfAborted()
    await rename(candidate, path)
    return path
  })()
  preparing.set(path, work)
  try { return await work } finally { preparing.delete(path) }
}

type CliOptions = {binary: string; model: string; directory: string; language: string; signal: AbortSignal}
type SessionOptions = {userData: string; resources: string; signal: AbortSignal; language?: string; progress: Progress}

async function runCli(options: CliOptions, cwd: string, samples: Float32Array, signal: AbortSignal) {
  signal.throwIfAborted()
  const lib = dirname(options.binary)
  const env: NodeJS.ProcessEnv = {
    HOME: cwd, USERPROFILE: cwd, TMP: cwd, TEMP: cwd, TMPDIR: cwd, XDG_CACHE_HOME: cwd, PATH: lib,
    LANG: 'en_US.UTF-8', GGML_BACKEND_PATH: lib, OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '1',
  }
  if (process.platform === 'linux') env.LD_LIBRARY_PATH = lib
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot
    env.WINDIR = process.env.WINDIR
  }
  const args = ['--backend', 'cohere_v2', '--model', options.model, '--language', options.language,
    '--no-gpu', '--threads', String(Math.min(4, availableParallelism())), '--beam-size', '1',
    '--transcript-mode', 'verbatim', '--require-word-timestamps', '--output-json-full',
    '--no-prints', '--output-file', 'result', '--file', '-']
  const child = spawn(options.binary, args, {cwd, env, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore']})
  const stop = () => { child.kill('SIGKILL') }
  signal.addEventListener('abort', stop, { once: true })
  let failure: Error | undefined
  child.on('error', err => { failure = err })
  child.stdin.on('error', err => { failure ??= err })
  try {
    const closed = new Promise<[number | null, NodeJS.Signals | null]>(resolve =>
      child.once('close', (code, reason) => resolve([code, reason])))
    child.stdin.end(wavBytes(samples))
    const [code, reason] = await closed
    signal.throwIfAborted()
    if (failure || code !== 0) {
      throw new Error('Nano 실행에 실패했습니다 (' + (failure?.message ?? reason ?? code) + '). 이 설치본의 Nano 실행 파일을 확인하세요.')
    }
  } finally { signal.removeEventListener('abort', stop) }
}

export function createNanoCli(options: CliOptions): Transcribe {
  return async (chunk, request) => {
    const deadline = AbortSignal.timeout(Math.max(300_000, Math.ceil(chunk.samples.length / 16 * 15)))
    const signal = AbortSignal.any([options.signal, deadline, ...(request?.signal ? [request.signal] : [])])
    signal.throwIfAborted()
    if (!chunk.samples.length) return []
    const cwd = await mkdtemp(join(options.directory, 'chunk-'))
    try {
      await runCli(options, cwd, chunk.samples, signal)
      const path = join(cwd, 'result.json')
      if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error('Nano의 전사 결과 크기가 구간 한도를 초과했습니다.')
      const output: unknown = JSON.parse(await readFile(path, { encoding: 'utf8', signal }))
      return nanoLines(output, chunk)
    } finally {
      await rm(cwd, {recursive: true, force: true, maxRetries: 3})
    }
  }
}

const runtimeError = () => new Error('이 설치본에서 검증된 Nano 실행 파일을 확인하지 못했습니다. 이 운영체제용 Achmage Yogurt를 다시 설치하세요.')
type RuntimePin = {archive: string; sha256: string}
const targets: Record<string, Record<string, RuntimePin>> = assets.targets

async function nativeBinary(resources: string): Promise<string> {
  const target = targets[process.platform + '-' + process.arch]
  if (!target) throw new Error('Nano는 Windows x64, macOS Apple Silicon, Linux x64 설치본에서 사용할 수 있습니다.')
  const variant = process.platform === 'linux' ? linuxNanoVariant(await readFile('/proc/cpuinfo', 'utf8').catch(() => '')) : 'cpu'
  const pin = target[variant], root = join(resources, 'nano'), dir = join(root, variant)
  const name = process.platform === 'win32' ? 'crispasr.exe' : 'crispasr'
  let manifest: unknown
  try { manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) } catch { throw runtimeError() }
  if (!isObject(manifest) || manifest.version !== RUNTIME_VERSION || manifest.platform !== process.platform || manifest.arch !== process.arch ||
      !isObject(manifest.variants)) throw runtimeError()
  const shipped = manifest.variants[variant]
  if (!isObject(shipped) || shipped.archive !== pin.archive || shipped.sha256 !== pin.sha256 ||
      !isObject(shipped.files) || !shipped.files[name] || !shipped.files.LICENSE || !shipped.files['THIRD_PARTY_NOTICES.txt']) throw runtimeError()
  const files = shipped.files, names = await readdir(dir).catch(() => { throw runtimeError() })
  if (names.length !== Object.keys(files).length) throw runtimeError()
  for (const file of names) {
    if (file !== basename(file) || typeof files[file] !== 'string' || await realDeps.hashFile(join(dir, file)) !== files[file]) throw runtimeError()
  }
  return join(dir, name)
}

const initialized = new Map<string, Promise<void>>()
async function jobDirectory(userData: string) {
  const path = join(userData, 'nano-jobs')
  if (!initialized.has(path)) {
    const setup = (async () => {
      await mkdir(path, { recursive: true, mode: 0o700 })
      // The single-instance app may have exited before deleting its last private JSON result.
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory() && /^chunk-[a-zA-Z0-9]{6}$/.test(entry.name)) {
          await rm(join(path, entry.name), {recursive: true, force: true, maxRetries: 2})
        }
      }
    })()
    initialized.set(path, setup)
    setup.catch(() => initialized.delete(path))
  }
  await initialized.get(path)
  return path
}

const languages = new Set(['auto', 'ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi', 'zh'])
export async function withNanoSession<T>(options: SessionOptions, use: (transcribe: Transcribe) => Promise<T>): Promise<T> {
  const language = options.language ?? 'auto'
  if (!languages.has(language)) throw new Error('Nano가 지원하지 않는 언어입니다. 설정에서 Whisper를 선택하세요.')
  options.signal.throwIfAborted()
  const binary = await nativeBinary(options.resources)
  const model = await ensurePinnedModel(join(options.userData, 'models'), assets.model, options.signal, options.progress)
  const directory = await jobDirectory(options.userData)
  options.signal.throwIfAborted()
  return use(createNanoCli({binary, model, directory, language, signal: options.signal}))
}
