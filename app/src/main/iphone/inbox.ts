import { createHash, randomUUID } from 'node:crypto'
import { constants, createWriteStream, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs'
import { lstat, mkdtemp, open, readdir, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { IphoneInboxState, IphoneRecording } from '../../shared/iphoneInbox'
import type { NoteStatus } from '../../shared/types'
import type { ImportManager } from '../imports'
import { command, mediaTool } from '../imports/tools'

const MAX_BYTES = 10_000_000_000
const HASH = /^[a-f0-9]{64}$/
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const STABLE_MS = 4000
const RETRY_MS = 60_000

type Receipt = Pick<IphoneRecording, 'id' | 'title' | 'bytes' | 'durationMs' | 'receivedAt'> & {
  sha256: string
  sources: string[]
}
type InboxOptions = {
  root: string
  imports: Pick<ImportManager, 'add' | 'list' | 'retry' | 'usable'>
  notesStatus: (id: string) => NoteStatus
  organize: (id: string) => Promise<void>
  changed: () => void
  clock?: () => number
}
type Observation = { key: string; firstSeen: number; retryAt?: number; message?: string }

function fileKey(path: string, stat: Stats) {
  return createHash('sha256').update(JSON.stringify([
    path, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs,
  ])).digest('hex')
}

function titleFromName(name: string) {
  return name.replace(/(?:--ay-[0-9]{9})?(?:[.]m4a)+$/i, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) || '아이폰 녹음'
}

/** The completed m4a must have a full media-data box and its index. A front-loaded index alone can probe while the sync copy is still incomplete. */
async function assertM4aStructure(handle: FileHandle, bytes: number) {
  let offset = 0
  let ftyp = false
  let moov = false
  let mdat = false
  const header = Buffer.alloc(16)
  for (let boxes = 0; offset < bytes && boxes < 100_000; boxes++) {
    if ((await handle.read(header, 0, 8, offset)).bytesRead !== 8) break
    const type = header.toString('ascii', 4, 8)
    let size = header.readUInt32BE()
    let headerSize = 8
    if (size === 1) {
      if ((await handle.read(header, 8, 8, offset + 8)).bytesRead !== 8) break
      size = Number(header.readBigUInt64BE(8))
      headerSize = 16
    }
    if (!Number.isSafeInteger(size) || size < headerSize || size > bytes - offset) break
    ftyp ||= type === 'ftyp'
    moov ||= type === 'moov' && size > headerSize
    mdat ||= type === 'mdat' && size > headerSize
    offset += size
  }
  if (offset !== bytes || !ftyp || !moov || !mdat) {
    throw new Error('M4A 파일이 아직 완전히 동기화되지 않았거나 읽을 수 없습니다.')
  }
}

async function probeRecording(path: string, signal: AbortSignal) {
  const output = await command(mediaTool('ffprobe'), [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0',
    '-select_streams', 'a:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', path,
  ], AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
  const data = JSON.parse(output) as { streams?: { codec_type?: string }[]; format?: { duration?: string } }
  const ms = Math.round(Number(data.format?.duration) * 1000)
  if (!data.streams?.some(stream => stream.codec_type === 'audio') || !Number.isFinite(ms) || ms <= 0) {
    throw new Error('M4A에서 재생할 음성을 확인하지 못했습니다.')
  }
  return ms
}

export class IphoneInbox {
  private readonly directory: string
  private readonly receipts = new Map<string, Receipt>()
  private readonly hashes = new Map<string, Receipt>()
  private readonly receivedSources = new Set<string>()
  private readonly observations = new Map<string, Observation>()
  private readonly organizing = new Set<string>()
  private folder: string | null = null
  private autoOrganize = false
  private controller = new AbortController()
  private current?: Promise<void>
  private pending = 0
  private message?: string

  constructor(private readonly options: InboxOptions) {
    this.directory = join(options.root, 'iphone-inbox')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[.]receiving-[a-zA-Z0-9]{6}$/.test(entry.name)) {
        // Only abandoned staging created by this inbox. A finished recording is stored under its UUID.
        try { rmSync(join(this.directory, entry.name), { recursive: true, force: true }) }
        catch { /* The sync folder's original remains available. */ }
        continue
      }
      if (!entry.isDirectory() || !ID.test(entry.name)) continue
      try {
        const receipt = JSON.parse(readFileSync(join(this.directory, entry.name, 'receipt.json'), 'utf8')) as Receipt
        if (receipt.id === entry.name && HASH.test(receipt.sha256) && Array.isArray(receipt.sources)) {
          this.remember(receipt)
        }
      } catch { /* A damaged receipt must not block other recordings. */ }
    }
  }

  configure(folder: string | null, autoOrganize: boolean) {
    this.autoOrganize = autoOrganize
    if (this.folder === folder) {
      this.options.changed()
      return
    }
    this.controller.abort()
    this.controller = new AbortController()
    this.folder = folder
    this.observations.clear()
    this.health(0)
    this.options.changed()
  }

  close() {
    this.controller.abort()
  }

  playbackDir(id: string) {
    return this.receipts.has(id) ? join(this.directory, id) : undefined
  }

  get state(): IphoneInboxState {
    const jobs = new Map(this.options.imports.list()
      .filter(job => job.externalSource?.provider === 'iphone')
      .map(job => [job.externalSource!.id, job]))
    const recordings: IphoneRecording[] = []
    for (const receipt of this.receipts.values()) {
      const { sources: _sources, sha256: _sha256, ...info } = receipt
      const job = jobs.get(info.id)
      if (job && !this.options.imports.usable(job)) continue
      if (!job) {
        recordings.push({ ...info, status: 'received' })
        continue
      }
      const row = { ...info, meetingId: job.meetingId, message: job.message }
      if (job.stage === 'done' && job.meetingId) {
        const status = this.options.notesStatus(job.meetingId)
        if (status === 'done') recordings.push({ ...row, status: 'done', message: undefined })
        else if (status === 'writing' || status === 'waiting') recordings.push({ ...row, status: 'organizing', message: undefined })
        else if (status === 'failed' || status === 'empty') recordings.push({ ...row, status: 'organize-error', message: undefined })
        else recordings.push({ ...row, status: 'transcribed', message: undefined })
      } else {
        const failed = ['failed', 'interrupted', 'cancelled'].includes(job.stage)
        recordings.push({ ...row, status: failed ? 'asr-error' : 'transcribing' })
      }
    }
    recordings.sort((a, b) => b.receivedAt - a.receivedAt)
    return { folder: this.folder, autoOrganize: this.autoOrganize, pending: this.pending, message: this.message, recordings }
  }

  async process(id: string) {
    const receipt = this.receipts.get(id)
    if (!receipt) throw new Error('받은 녹음을 찾지 못했습니다.')
    const job = this.options.imports.list().find(job => job.externalSource?.provider === 'iphone' && job.externalSource.id === id)
    if (!job) {
      this.options.imports.add({
        paths: [join(this.directory, id, 'them.m4a')], title: receipt.title,
        externalSource: { provider: 'iphone', id }, autoOrganize: true,
      })
      return
    }
    if (!this.options.imports.usable(job)) throw new Error('휴지통으로 옮긴 기록입니다.')
    if (job.stage !== 'done') {
      this.options.imports.retry(job.id)
      return
    }
    const meetingId = job.meetingId
    if (!meetingId || this.organizing.has(meetingId)) return
    if (!['idle', 'failed', 'empty'].includes(this.options.notesStatus(meetingId))) return
    this.organizing.add(meetingId)
    try { await this.options.organize(meetingId) }
    finally { this.organizing.delete(meetingId) }
  }

  scan(force = false): Promise<void> {
    if (this.current) return this.current
    const folder = this.folder
    const signal = this.controller.signal
    if (!folder || signal.aborted) return Promise.resolve()
    this.current = this.readFolder(folder, signal, force).finally(() => { this.current = undefined })
    return this.current
  }

  private health(pending: number, message?: string) {
    if (this.pending === pending && this.message === message) return
    this.pending = pending
    this.message = message
    this.options.changed()
  }

  private remember(receipt: Receipt) {
    this.receipts.set(receipt.id, receipt)
    this.hashes.set(receipt.sha256, receipt)
    for (const key of receipt.sources) if (HASH.test(key)) this.receivedSources.add(key)
  }

  private async readFolder(folder: string, signal: AbortSignal, force: boolean) {
    let names: string[]
    try {
      if (!(await lstat(folder)).isDirectory()) throw new Error('Not a folder')
      names = (await readdir(folder, { withFileTypes: true }))
        .filter(entry => entry.isFile() && !entry.name.startsWith('.') && /[.]m4a$/i.test(entry.name))
        .map(entry => entry.name)
    } catch {
      if (!signal.aborted) this.health(0, '연결한 폴더를 읽을 수 없습니다. Dropbox 동기화나 폴더 위치를 확인하세요.')
      return
    }
    if (signal.aborted) return
    const present = new Set(names)
    for (const name of this.observations.keys()) if (!present.has(name)) this.observations.delete(name)
    let pending = 0
    let problem: string | undefined
    for (const name of names) {
      if (signal.aborted) return
      const path = join(folder, name)
      try {
        const stat = await lstat(path)
        if (!stat.isFile()) continue
        const key = fileKey(path, stat)
        if (this.receivedSources.has(key)) continue
        const now = this.options.clock?.() ?? Date.now()
        let observation = this.observations.get(name)
        if (!observation || key !== observation.key) {
          observation = { key, firstSeen: now }
          this.observations.set(name, observation)
        }
        if (now - observation.firstSeen < STABLE_MS || !force && (observation.retryAt ?? 0) > now) {
          pending++
          problem ??= observation.message
          continue
        }
        this.health(pending + 1)
        try {
          const receipt = await this.receive(path, name, stat, key, signal)
          this.observations.delete(name)
          if (receipt && this.autoOrganize && !signal.aborted) {
            await this.process(receipt.id).catch(() => {
              problem = '원음은 받았습니다. 전사 + 정리 버튼으로 다시 시작하세요.'
            })
          }
        } catch (error) {
          if (signal.aborted) return
          const noDisk = (error as NodeJS.ErrnoException).code === 'ENOSPC'
          observation.message = stat.size > MAX_BYTES
            ? '한 파일은 10GB까지 받을 수 있습니다.'
            : noDisk
            ? '이 컴퓨터에 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 확인하세요.'
            : '아직 읽을 수 없는 녹음이 있습니다. Dropbox 동기화가 끝난 뒤 다시 확인하세요.'
          observation.retryAt = now + RETRY_MS
          pending++
          problem ??= observation.message
        }
      } catch {
        pending++
        problem ??= '아직 읽을 수 없는 녹음이 있습니다. Dropbox 동기화를 확인하세요.'
      }
    }
    if (!signal.aborted) this.health(pending, problem)
  }

  private async receive(path: string, name: string, stat: Stats, key: string, signal: AbortSignal) {
    if (stat.size < 24 || stat.size > MAX_BYTES) throw new Error('음성 파일 크기를 확인하세요.')
    const staging = await mkdtemp(join(this.directory, '.receiving-'))
    const target = join(staging, 'them.m4a')
    try {
      const flags = process.platform === 'win32'
        ? constants.O_RDONLY
        : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
      const source = await open(path, flags)
      const hash = createHash('sha256')
      let bytes = 0
      try {
        const opened = await source.stat()
        if (!opened.isFile() || fileKey(path, opened) !== key) throw new Error('동기화 중입니다.')
        // Inspect the bounded headers before copying. The input stays open so a replaced file cannot change the bytes we read.
        await assertM4aStructure(source, stat.size)
        const check = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            bytes += chunk.length
            hash.update(chunk)
            done(null, chunk)
          },
        })
        await pipeline(
          source.createReadStream({ autoClose: false, start: 0, end: stat.size - 1 }),
          check, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal },
        )
        if (bytes !== stat.size || fileKey(path, await source.stat()) !== key || fileKey(path, await lstat(path)) !== key) {
          throw new Error('동기화 중입니다.')
        }
      } finally {
        await source.close()
      }
      const sha256 = hash.digest('hex')
      signal.throwIfAborted()
      const duplicate = this.hashes.get(sha256)
      if (duplicate) {
        const next = { ...duplicate, sources: [...duplicate.sources, key] }
        const receiptPath = join(this.directory, duplicate.id, 'receipt.json')
        writeFileSync(receiptPath + '.tmp', JSON.stringify(next), { mode: 0o600 })
        renameSync(receiptPath + '.tmp', receiptPath)
        this.remember(next)
        return
      }
      const durationMs = await probeRecording(target, signal)
      signal.throwIfAborted()
      if (fileKey(path, await lstat(path)) !== key) throw new Error('동기화 중입니다.')
      signal.throwIfAborted()
      const receipt: Receipt = {
        id: randomUUID(), title: titleFromName(name), bytes, durationMs,
        receivedAt: Date.now(), sha256, sources: [key],
      }
      writeFileSync(join(staging, 'receipt.json'), JSON.stringify(receipt), { mode: 0o600 })
      renameSync(staging, join(this.directory, receipt.id))
      this.remember(receipt)
      this.options.changed()
      return receipt
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  }
}
