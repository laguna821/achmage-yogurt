import { randomUUID } from 'node:crypto'
import type { AudioExt } from '../audio'
import type { Segment, Store } from '../store'
import type { FileRequest } from './fileProcessor'
import { directSource, openRetainedSource, retainedSource, type RetainedSource } from './recordingSource'
export { hasRecordingParts } from './recordingSource'

export type RecordingFinalRequest = FileRequest & { direct: boolean }

export type RecordingFinalState = { state: 'pending' | 'running' | 'failed'; message: string; speakerCount?: number }
type RerunInfo = { available: boolean; message: string; canImport?: boolean }
type Job = { meeting_id: string; start_ms: number; speaker_count: number | null; error: string | null; rerun_id: string | null; rerun_source: string | null }
type MeetingJob = Job & { state: string; trashed_at: number | null }

type Dependencies = {
  store: Pick<Store, 'db' | 'segments'>
  dirOf(id: string): string
  exts: AudioExt[]
  ready(id: string): Promise<void>
  available(): boolean
  rerunBlocked?(id: string): string | undefined
  transcribe(request: RecordingFinalRequest): Promise<boolean>
  changed?(id: string, state: RecordingFinalState | null): void
  completed?(id: string): void
}

const queued = '이 기기에서 Nano 최종 전사를 시작할 차례를 기다리고 있습니다.'
const working = '녹음 파일을 확인하고 Nano 최종 전사를 준비하고 있습니다.'
const interrupted = '녹음이 재개되거나 기록이 이동되어 전사 준비를 중단했습니다.'
const jobColumns = 'j.meeting_id,j.start_ms,j.speaker_count,j.error,j.rerun_id,j.rerun_source'

/** A row exists from the start of a Nano recording until its final transcript is durable.
 * A resumed recording can append to a legacy, imported or previously finalized transcript. */
export class RecordingFinals {
  private current?: { id: string; abort: AbortController; done: Promise<void>; message: string }
  private suspended = new Set<string>()
  private readers = new Map<string, Set<(error?: Error) => void>>()

  constructor(private d: Dependencies) {
    d.store.db.exec(`CREATE TABLE IF NOT EXISTS recording_finals (
      meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
      start_ms INTEGER NOT NULL, speaker_count INTEGER, error TEXT, rerun_id TEXT, rerun_source TEXT, rerun_baseline TEXT
    )`)
    const cols = d.store.db.prepare('PRAGMA table_info(recording_finals)').all().map(row => row.name)
    if (!cols.includes('rerun_id')) d.store.db.exec('ALTER TABLE recording_finals ADD COLUMN rerun_id TEXT')
    if (!cols.includes('rerun_source')) d.store.db.exec('ALTER TABLE recording_finals ADD COLUMN rerun_source TEXT')
    if (!cols.includes('rerun_baseline')) d.store.db.exec('ALTER TABLE recording_finals ADD COLUMN rerun_baseline TEXT')
  }

  private job(id: string): MeetingJob | undefined {
    return this.d.store.db.prepare(`SELECT ${jobColumns},m.state,m.trashed_at FROM recording_finals j
      JOIN meetings m ON m.id = j.meeting_id WHERE j.meeting_id = ?`).get(id) as MeetingJob | undefined
  }

  get running(): boolean { return !!this.current }

  pending(id: string): boolean { return !!this.job(id) }

  get(id: string): RecordingFinalState | null {
    const job = this.job(id)
    if (!job || job.trashed_at != null) return null
    const active = this.current?.id === id ? this.current : undefined
    return {
      state: job.error ? 'failed' : active ? 'running' : 'pending',
      message: job.error || active?.message || (job.state === 'recording' ? '녹음을 끝내면 Nano 최종 전사가 시작됩니다.' : queued),
      ...(job.speaker_count == null ? {} : { speakerCount: job.speaker_count }),
    }
  }

  private notify(id: string): void {
    try { this.d.changed?.(id, this.get(id)) }
    catch (e) { console.warn('Recording final status notification failed', id, e) }
  }

  restoreStatuses(): void {
    const rows = this.d.store.db.prepare('SELECT meeting_id FROM recording_finals').all()
    for (const row of rows) this.notify(String(row.meeting_id))
  }

  private wakeReaders(id: string, error?: Error): void {
    const waiting = this.readers.get(id)
    this.readers.delete(id)
    for (const finish of waiting ?? []) finish(error)
  }

  start(id: string, startMs = 0): void {
    const from = Math.max(0, Math.round(startMs))
    if (!Number.isSafeInteger(from)) throw new Error('녹음 시작 시간을 확인하지 못했습니다.')
    const db = this.d.store.db
    db.exec('BEGIN')
    try {
      db.prepare(`INSERT INTO recording_finals (meeting_id, start_ms) VALUES (?, ?)
        ON CONFLICT(meeting_id) DO UPDATE SET start_ms = CASE WHEN rerun_id IS NULL THEN MIN(start_ms, excluded.start_ms)
          ELSE excluded.start_ms END, error = NULL, rerun_id = NULL, rerun_source = NULL, rerun_baseline = NULL`).run(id, from)
      db.prepare('UPDATE meetings SET transcription_pending = 1 WHERE id = ?').run(id)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    this.notify(id)
  }

  private selectRerun(id: string): { message: string; source?: RetainedSource; canImport?: boolean } {
    const meeting = this.d.store.db.prepare('SELECT state, trashed_at FROM meetings WHERE id = ?').get(id)
    if (!meeting || meeting.trashed_at != null) return { message: '기록을 찾을 수 없습니다.' }
    if (!['done','stopped'].includes(String(meeting.state)) || this.suspended.has(id)) return { message: '녹음을 마친 뒤 다시 전사할 수 있습니다.' }
    const previous = this.job(id)
    if (previous && (!previous.rerun_id || !previous.error)) return { message: '이 기록에 최종 전사 작업이 있습니다.' }
    const blocked = this.d.rerunBlocked?.(id)
    if (blocked) return { message: blocked }
    try {
      const source = retainedSource(this.d.dirOf(id), this.d.exts)
      return source ? { source, message: '새 Nano 전사가 완료되면 이 기록에 적용됩니다. 이전 전사와 작성한 노트는 보관됩니다.' }
        : { message: '이 기기에 보관된 원음이 없습니다. 원본을 다시 가져오면 새 기록이 생깁니다.', canImport: true }
    } catch (e) { return { message: e instanceof Error ? e.message : String(e) } }
  }

  rerunInfo(id: string): RerunInfo {
    const { source, message, canImport } = this.selectRerun(id)
    return { available: !!source, message, ...(canImport ? { canImport } : {}) }
  }

  rerun(id: string): void {
    const previous = this.job(id)
    if (previous?.rerun_id && !previous.error) return
    const { source, message } = this.selectRerun(id), db = this.d.store.db
    if (!source) throw new Error(message)
    db.exec('BEGIN')
    try {
      const baseline = this.d.store.segments(id, { hidden: true })
      db.prepare(`INSERT INTO recording_finals(meeting_id,start_ms,rerun_id,rerun_source,rerun_baseline) VALUES (?,0,?,?,?)
        ON CONFLICT(meeting_id) DO UPDATE SET rerun_id=excluded.rerun_id, rerun_source=excluded.rerun_source,
        rerun_baseline=excluded.rerun_baseline, error=NULL`)
        .run(id, randomUUID(), JSON.stringify(source), JSON.stringify(baseline))
      db.prepare('UPDATE meetings SET transcription_pending = 1 WHERE id = ?').run(id)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    this.notify(id)
  }

  setSpeakers(id: string, count: number | null): RecordingFinalState | null {
    if (count !== null && (!Number.isInteger(count) || count < 1 || count > 32)) throw new Error('화자 수는 1~32명 또는 자동으로 지정하세요.')
    const job = this.job(id)
    if (job && job.trashed_at == null && job.speaker_count !== count) {
      if (this.current?.id === id) this.current.abort.abort()
      this.d.store.db.prepare('UPDATE recording_finals SET speaker_count = ?, error = NULL WHERE meeting_id = ?').run(count, id)
      this.notify(id)
    }
    return this.get(id)
  }

  retry(id: string): void {
    if (!this.get(id)) return
    this.d.store.db.prepare('UPDATE recording_finals SET error = NULL WHERE meeting_id = ?').run(id)
    this.notify(id)
  }

  /** New live capture takes precedence, including when it belongs to another meeting. */
  interrupt(): void { this.current?.abort.abort() }

  suspend(id: string): void {
    this.suspended.add(id)
    if (this.current?.id === id) this.current.abort.abort()
    this.wakeReaders(id, new Error(interrupted))
  }

  release(id: string): void { this.suspended.delete(id) }

  settled(id: string): Promise<void> { return this.current?.id === id ? this.current.done : Promise.resolve() }

  waitReady(id: string): Promise<void> {
    const job = this.job(id)
    if (!job) return Promise.resolve()
    if (job.trashed_at != null || this.suspended.has(id)) return Promise.reject(new Error(interrupted))
    if (job.error) return job.rerun_id ? Promise.resolve() : Promise.reject(new Error(job.error))
    return new Promise<void>((resolve, reject) => {
      const waiting = this.readers.get(id) ?? new Set()
      waiting.add((error?: Error) => error ? reject(error) : resolve())
      this.readers.set(id, waiting)
    })
  }

  /** Polling also covers work left by a crash, a busy model, or another recording. */
  tick(): Promise<void> {
    if (this.current) return this.current.done
    if (!this.d.available()) return Promise.resolve()
    const jobs = this.d.store.db.prepare(`SELECT ${jobColumns} FROM recording_finals j JOIN meetings m ON m.id = j.meeting_id
      WHERE j.error IS NULL AND m.trashed_at IS NULL AND m.state IN ('stopped','done') ORDER BY m.started_at, j.meeting_id`).all() as Job[]
    const job = jobs.find(row => !this.suspended.has(row.meeting_id))
    if (!job) return Promise.resolve()
    const id = job.meeting_id, abort = new AbortController()
    const done = Promise.resolve().then(() => this.run(job, abort.signal)).finally(() => {
      if (this.current?.abort === abort) this.current = undefined
      this.notify(id)
    })
    this.current = { id, abort, done, message: working }
    this.notify(id)
    return done
  }

  private async run(job: Job, signal: AbortSignal): Promise<void> {
    const id = job.meeting_id, db = this.d.store.db
    try {
      await this.d.ready(id)
      if (signal.aborted || !this.d.available()) return
      const meeting = this.job(id)
      if (!meeting || meeting.trashed_at != null || meeting.state === 'recording') return
      const dir = this.d.dirOf(id)
      const source = job.rerun_id ? openRetainedSource(dir, JSON.parse(job.rerun_source!) as RetainedSource) : directSource(dir, this.d.exts)
      const baseline = job.rerun_id && db.prepare('SELECT rerun_baseline FROM recording_finals WHERE meeting_id = ?').get(id)?.rerun_baseline
      db.prepare('UPDATE meetings SET transcription_pending = 1 WHERE id = ?').run(id)
      const finished = await this.d.transcribe({
        id, ...source, signal, ...(job.rerun_id ? { rerunId: job.rerun_id } : {}),
        ...(typeof baseline === 'string' ? { rerunBaseline: JSON.parse(baseline) as Segment[] } : {}),
        ...(job.start_ms > 0 ? { range: { start: job.start_ms / 1000 } } : {}),
        ...(job.speaker_count == null ? {} : { speakerCount: job.speaker_count }),
        progress: message => {
          if (signal.aborted || this.current?.id !== id || this.current.message === message) return
          this.current.message = message
          this.notify(id)
        },
      })
      if (signal.aborted || !finished) return
      db.exec('BEGIN')
      try {
        db.prepare('UPDATE meetings SET transcription_pending = 0 WHERE id = ?').run(id)
        db.prepare('DELETE FROM recording_finals WHERE meeting_id = ?').run(id)
        db.exec('COMMIT')
      } catch (e) { db.exec('ROLLBACK'); throw e }
      this.wakeReaders(id)
    } catch (e) {
      if (signal.aborted) return
      const message = e instanceof Error ? e.message : String(e)
      db.prepare('UPDATE recording_finals SET error = ? WHERE meeting_id = ?').run(message, id)
      db.prepare('UPDATE meetings SET transcription_pending = ? WHERE id = ?').run(job.rerun_id ? 0 : 1, id)
      this.wakeReaders(id, job.rerun_id ? undefined : new Error(message))
      return
    }
    try { this.d.completed?.(id) }
    catch (e) { console.warn('Recording transcript saved; completion notification failed', id, e) }
  }
}
