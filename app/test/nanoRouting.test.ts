import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
vi.mock('electron', () => ({ app: { on: vi.fn() }, ipcMain: { handle: vi.fn() }, dialog: {}, safeStorage: {}, shell: {} }))
vi.mock('../src/main/imports/tools', () => ({ command: vi.fn(async () => { throw Error('unexpected media command') }), mediaTool: (s: string) => s, mediaNode: () => 'node' }))
import { command } from '../src/main/imports/tools'
import { ImportManager, importedTranscriptInfo } from '../src/main/imports'
import { PlaudImports } from '../src/main/plaud'
import { Store } from '../src/main/store'
import { activeMeeting, initMeetings, onMeetingStart, onMeetingStop, startMeeting, stopMeeting } from '../src/main/meeting'
import { Capture, encodeFrame, hookCapture, recordingFinished, type CaptureProc } from '../src/main/capture'
import { hookTranscription, transcriptFinished, transcribing } from '../src/main/asr'
import { RecordingFinals, type RecordingFinalRequest } from '../src/main/asr/recordingFinal'
import { hookRecordingFinalLifecycle } from '../src/main/asr/recordingLifecycle'

const cleanup: (() => void)[] = []
afterEach(() => { cleanup.splice(0).reverse().forEach(done => done()); vi.clearAllMocks() })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yogurt-nano-routing-'))
  const store = new Store(join(root, 'test.db'))
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }) })
  const transcribe = vi.fn(async () => true), transcribeFile = vi.fn(async () => true)
  const deps = { root, store, transcribe, transcribeFile, window: () => undefined, changed: () => {}, available: () => true, recording: () => false }
  return { root, store, deps }
}

it('imports cached Korean YouTube captions through the real queue without invoking an acoustic engine', async () => {
  const { root, store, deps } = fixture()
  const meeting = store.createMeeting({ title: '자막', startedAt: 1, endedAt: 2, state: 'stopped', eventId: null, app: null, attendees: [] })
  const imports = join(root, 'imports'), original = join(root, 'meetings', meeting.id, 'original')
  mkdirSync(imports); mkdirSync(original, { recursive: true })
  const id = 'a0f7df25-809b-4dcd-91bb-1448c1abe46c'
  writeFileSync(join(original, 'youtube.info.json'), JSON.stringify({ title: '캡션 강의', subtitles: { ko: [{}] } }))
  writeFileSync(join(original, 'youtube.ko.vtt'), 'WEBVTT\n\n00:00:12.000 --> 00:00:14.500\n기존 한국어 캡션\n')
  writeFileSync(join(imports, id + '.json'), JSON.stringify({ id, meetingId: meeting.id, title: '자막', files: [], caption: true,
    url: 'https://www.youtube.com/watch?v=abcdefghijk', start: 10, end: 15, stage: 'interrupted', message: '', createdAt: 1, updatedAt: 1 }))
  const manager = new ImportManager(deps)
  manager.retry(id)
  await vi.waitFor(() => expect(manager.list()[0].stage).toBe('done'))
  expect(store.segments(meeting.id)).toMatchObject([{ startMs: 2000, endMs: 4500, text: '기존 한국어 캡션', track: 'them' }])
  expect(importedTranscriptInfo(root, meeting.id)).toEqual({ kind: 'youtube-captions', timed: true })
  expect(deps.transcribe).not.toHaveBeenCalled()
  expect(deps.transcribeFile).not.toHaveBeenCalled()
  expect(command).not.toHaveBeenCalled()
})

it('imports existing Plaud turns and speakers all the way into the record, without audio acquisition or ASR', async () => {
  const { root, store, deps } = fixture()
  const manager = new ImportManager(deps), fetchAudio = vi.fn(async () => { throw Error('unexpected audio request') })
  const call = vi.fn(async (name: string) => {
    if (name === 'get_file') return { name: '면담', start_at: '2026-11-17T12:00:00Z' }
    if (name === 'get_note') return []
    if (name === 'get_transcript') return { file_id: 'r1', block: 'transaction', total: 1, offset: 0, next_cursor: null,
      segments: [{ content: '기존 한국어 기록', speaker: '참석자', start_time: 120, end_time: 790 }] }
    throw Error('unexpected Plaud method')
  })
  const job = await new PlaudImports(root, { call }, manager, fetchAudio).import('r1', { mode: 'transcript' })
  expect(job.stage).toBe('done')
  expect(store.segments(job.meetingId!)).toMatchObject([{ text: '기존 한국어 기록', track: 'them', speaker: '참석자', startMs: 120, endMs: 790 }])
  expect(importedTranscriptInfo(root, job.meetingId)).toEqual({ kind: 'plaud-transcript', timed: true })
  expect(fetchAudio).not.toHaveBeenCalled()
  expect(deps.transcribe).not.toHaveBeenCalled()
  expect(deps.transcribeFile).not.toHaveBeenCalled()
  expect(command).not.toHaveBeenCalled()
})

it('shows real timestamps after replacing an untimed imported transcript, retaining its original provenance', () => {
  const { root, store } = fixture()
  const m = store.createMeeting({ title: '면담', startedAt: 1, endedAt: 2, state: 'stopped', eventId: null, app: null, attendees: [] })
  const dir = join(root, 'meetings', m.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'import-transcript.json'), JSON.stringify({ kind: 'plaud-transcript', timed: false }))
  const span = { meetingId: m.id, track: 'them' as const, startMs: 0, endMs: 0, speaker: null, text: '수기 전사' }
  store.addSegments([span])
  expect(importedTranscriptInfo(root, m.id, store)).toEqual({ kind: 'plaud-transcript', timed: false })
  store.deleteSegments(store.segments(m.id).map(row => row.id))
  store.addSegments([{ ...span, endMs: 3000, text: '원음 전사' }])
  expect(importedTranscriptInfo(root, m.id, store)).toEqual({ kind: 'plaud-transcript', timed: true })
})

it('routes a room recording from the actual start and saved-stop hooks after native audio and live preview finish', async () => {
  const { root, store } = fixture()
  initMeetings(store)
  const dirOf = (id: string) => join(root, 'meetings', id)
  let finishRecorder!: () => void
  const flushed = new Promise<void>(resolve => { finishRecorder = resolve })
  let heard!: () => void, savePreview!: () => void
  const startedPreview = new Promise<void>(resolve => { heard = resolve })
  const allowPreview = new Promise<void>(resolve => { savePreview = resolve })
  const drained = (id: string) => Promise.all([recordingFinished(id), transcriptFinished(id)])
  const transcribe = vi.fn(async (r: RecordingFinalRequest) => {
    expect(activeMeeting()).toBeNull()
    expect(store.segments(r.id).some(row => row.text === '실시간 미리보기')).toBe(true)
    expect(readFileSync(r.file, 'utf8')).toBe('microphone')
    expect(readFileSync(r.sourceTracks!.them!, 'utf8')).toBe('room sound')
    return true
  })
  const jobs = new RecordingFinals({ store, available: () => !activeMeeting() && !transcribing(), transcribe, exts: ['ogg'], dirOf,
    ready: async id => { await drained(id) } })
  cleanup.push(hookRecordingFinalLifecycle(() => jobs, () => true, drained))
  cleanup.push(hookTranscription({ store, modelPath: () => 'fixture', warn: () => {}, send: () => {}, holdMs: 0,
    transcriber: async chunk => {
      heard(); await allowPreview
      return [{ track: chunk.track, startMs: chunk.startMs, endMs: chunk.startMs + 900, text: '실시간 미리보기' }]
    } }))
  hookCapture({ dirOf, onStart: fn => cleanup.push(onMeetingStart(fn)), onStop: fn => cleanup.push(onMeetingStop(fn)), stopMeeting,
    start: dir => {
      mkdirSync(dir, { recursive: true })
      const ev = new EventEmitter(), stdin = new PassThrough(), stdout = new PassThrough()
      const proc: CaptureProc = { stdin, stdout, on: (e, fn) => { ev.on(e, fn); return proc }, kill: () => { ev.emit('exit', 0, null); return true } }
      stdin.on('data', (d: Buffer) => { if (d.toString().includes('stop')) void flushed.then(() => {
        const audio = Float32Array.from({ length: 32000 }, (_, i) => i < 16000 ? 0.3 * Math.sin(i / 10) : 0)
        for (let i = 0; i < audio.length; i += 1600) stdout.write(encodeFrame({ t: 'pcm', track: 'me', ms: i / 16, samples: audio.subarray(i, i + 1600) }))
        writeFileSync(join(dir, 'me.ogg'), 'microphone'); writeFileSync(join(dir, 'them.ogg'), 'room sound')
        ev.emit('exit', 0, null)
      }) })
      return new Capture(proc)
    }, join: async () => {} })
  const m = startMeeting({ title: '회의실', app: null, event: null })
  expect(jobs.pending(m.id)).toBe(true)
  store.setNotes(m.id, { mine: '녹음 중에 쓴 메모', enhanced: '편집한 노트', edited: true })
  stopMeeting(m.id)
  const saved = jobs.waitReady(m.id)
  expect(transcribe).not.toHaveBeenCalled()
  finishRecorder()
  await startedPreview
  await recordingFinished(m.id)
  expect(transcribe).not.toHaveBeenCalled()
  savePreview()
  await saved
  expect(transcribe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: m.id, direct: true,
    sourceTracks: { me: join(dirOf(m.id), 'me.ogg'), them: join(dirOf(m.id), 'them.ogg') } }))
  expect(store.notes(m.id)).toEqual({ mine: '녹음 중에 쓴 메모', enhanced: '편집한 노트', edited: true })
})
