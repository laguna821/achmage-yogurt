import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Store } from '../src/main/store'
import { RecordingFinals, type RecordingFinalRequest } from '../src/main/asr/recordingFinal'

const stores: Store[] = [], roots: string[] = []
afterEach(() => {
  stores.splice(0).forEach(store => store.close())
  roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }))
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yogurt-recording-final-'))
  roots.push(root)
  const open = () => {
    const store = openStore(join(root, 'yogurt.db'))
    stores.push(store)
    return store
  }
  const store = open()
  const dirOf = (id: string) => join(root, id)
  const meeting = (state: 'recording' | 'done' = 'recording') => {
    const m = store.createMeeting({ title: 'Field notes', startedAt: 100, endedAt: state === 'done' ? 200 : null, eventId: null, app: null, state, attendees: [] })
    mkdirSync(dirOf(m.id))
    return m.id
  }
  const stop = (id: string) => store.updateMeeting(id, { state: 'stopped', endedAt: 200 })
  const audio = (id: string, name: string) => {
    const file = join(dirOf(id), name)
    writeFileSync(file, 'captured bytes')
    return file
  }
  const create = (run: (r: RecordingFinalRequest) => Promise<boolean>, db = store, completed?: (id: string) => void) =>
    new RecordingFinals({ store: db, dirOf, exts: ['ogg', 'm4a', 'wav'], ready: async () => {}, available: () => true, transcribe: run, completed })
  return { store, open, create, meeting, stop, audio, dirOf }
}

it('runs Nano only for a stopped direct capture and passes both native tracks', async () => {
  const f = fixture(), id = f.meeting()
  const legacy = f.meeting('done')
  const old = f.audio(legacy, 'me.ogg')
  const me = f.audio(id, 'me.ogg'), them = f.audio(id, 'them.ogg')
  const run = vi.fn(async (_: RecordingFinalRequest) => true)
  const jobs = f.create(run)
  jobs.start(id)
  expect(jobs.pending(id)).toBe(true)
  expect(jobs.pending(legacy)).toBe(false)
  await jobs.tick()
  expect(run).not.toHaveBeenCalled()
  f.stop(id)
  const finished = jobs.waitReady(id)
  await jobs.tick()
  await finished
  await jobs.tick()
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0][0]).toMatchObject({ id, file: me, direct: true, sourceTracks: { me, them } })
  expect(jobs.pending(id)).toBe(false)
  expect(existsSync(old)).toBe(true)
})

it('resumes an interrupted capture after reopening without modifying a personal note', async () => {
  const f = fixture(), id = f.meeting()
  const them = f.audio(id, 'them.m4a')
  f.store.setNotes(id, { mine: 'saved while recording', enhanced: 'edited by a person', edited: true })
  const original = f.create(async () => false)
  original.start(id, 9100)
  original.setSpeakers(id, 3)
  const reopened = f.open()
  reopened.markInterrupted()
  const run = vi.fn(async (_: RecordingFinalRequest) => true)
  const resumed = f.create(run, reopened)
  await resumed.tick()
  expect(run.mock.calls[0][0]).toMatchObject({ id, file: them, sourceTracks: { them }, speakerCount: 3, range: { start: 9.1 } })
  expect(reopened.notes(id)).toEqual({ mine: 'saved while recording', enhanced: 'edited by a person', edited: true })
  expect(resumed.get(id)).toBeNull()
})

it('aborts work before resume, preserves the earliest unfinished interval, and gates generation', async () => {
  const f = fixture(), id = f.meeting()
  f.audio(id, 'me.ogg')
  let began!: () => void, observedAbort = false
  const entered = new Promise<void>(resolve => { began = resolve })
  const requests: RecordingFinalRequest[] = []
  const jobs = f.create(async request => {
    requests.push(request)
    if (requests.length === 1) {
      began()
      await new Promise<void>(resolve => request.signal.addEventListener('abort', () => { observedAbort = true; resolve() }, { once: true }))
      return false
    }
    return true
  })
  jobs.start(id, 2400)
  f.stop(id)
  const oldRead = jobs.waitReady(id)
  const interrupted = expect(oldRead).rejects.toThrow()
  const first = jobs.tick()
  await entered
  jobs.suspend(id)
  await Promise.all([first, interrupted, jobs.settled(id)])
  expect(observedAbort).toBe(true)
  expect(jobs.pending(id)).toBe(true)
  f.store.updateMeeting(id, { state: 'recording' })
  jobs.start(id, 8200)
  jobs.release(id)
  await jobs.tick()
  expect(requests).toHaveLength(1)
  f.stop(id)
  await jobs.tick()
  expect(requests[1].range).toEqual({ start: 2.4 })
  expect(jobs.pending(id)).toBe(false)
})

it('keeps a trashed pending capture dormant across restart until it is restored', async () => {
  const f = fixture(), id = f.meeting()
  f.audio(id, 'them.m4a')
  const run = vi.fn(async (_: RecordingFinalRequest) => true)
  const jobs = f.create(run)
  jobs.start(id)
  f.stop(id)
  f.store.trashMeeting(id)
  jobs.suspend(id)
  const reopened = f.open(), recovered = f.create(run, reopened)
  await recovered.tick()
  expect(run).not.toHaveBeenCalled()
  expect(recovered.get(id)).toBeNull()
  await expect(recovered.waitReady(id)).rejects.toThrow()
  reopened.restoreMeeting(id)
  recovered.release(id)
  await recovered.tick()
  expect(run).toHaveBeenCalledTimes(1)
})

it('keeps the recording available after a failed join or model error until an explicit retry', async () => {
  const f = fixture(), id = f.meeting()
  const me = f.audio(id, 'me.ogg'), part = f.audio(id, 'part.1.json')
  const run = vi.fn(async (_: RecordingFinalRequest) => { throw new Error('model failed') })
  const jobs = f.create(run)
  jobs.start(id)
  f.stop(id)
  await jobs.tick()
  expect(run).not.toHaveBeenCalled()
  expect(jobs.get(id)?.state).toBe('failed')
  await expect(jobs.waitReady(id)).rejects.toThrow()
  expect(existsSync(me)).toBe(true)
  rmSync(part)
  await jobs.tick()
  expect(run).not.toHaveBeenCalled()
  jobs.retry(id)
  await jobs.tick()
  expect(run).toHaveBeenCalledTimes(1)
  expect(jobs.get(id)?.message).toContain('model failed')
  expect(f.store.meeting(id)?.transcriptionPending).toBe(true)
})

it('keeps the final transcript committed if notifying the window fails', async () => {
  const f = fixture(), id = f.meeting()
  f.audio(id, 'me.ogg')
  const jobs = f.create(async () => true, f.store, () => { throw new Error('window closed') })
  jobs.start(id)
  f.stop(id)
  await jobs.tick()
  expect(jobs.pending(id)).toBe(false)
  expect(f.store.meeting(id)?.transcriptionPending).toBeFalsy()
})

it('reopens an explicit local rerun with its selected source, crop and identity, leaving edited notes available after a failed attempt', async () => {
  const f = fixture(), id = f.meeting('done')
  const root = f.dirOf(id)
  writeFileSync(join(root, 'import-source.json'), JSON.stringify({ url: 'https://youtu.be/abcdefghijk', start: 10, end: 14 }))
  mkdirSync(join(root, 'original'))
  const original = join(root, 'original', 'youtube.webm')
  writeFileSync(original, 'retained media')
  f.store.setNotes(id, { mine: '직접 쓴 메모', enhanced: '수정한 정리', edited: true })
  const oldRows = [{ meetingId: id, startMs: 0, endMs: 3000, speaker: '선생님', track: 'them' as const, text: '기존 전사입니다.' }]
  f.store.addSegments(oldRows)
  const failed = vi.fn(async (_: RecordingFinalRequest) => { throw new Error('분석 실패') })
  const before = f.create(failed)
  expect(before.rerunInfo(id).available).toBe(true)
  before.rerun(id)
  before.rerun(id)
  const resumed = f.create(failed, f.open())
  f.audio(id, 'me.ogg') // another eligible file must not change a queued user's choice
  await resumed.tick()
  expect(failed).toHaveBeenCalledOnce()
  const request = failed.mock.calls[0][0]
  expect(request).toMatchObject({ id, file: original, direct: false, range: { start: 10, end: 14 }, rerunId: expect.any(String) })
  expect(f.store.segments(id)[0]).toMatchObject(oldRows[0])
  expect(f.store.notes(id)).toEqual({ mine: '직접 쓴 메모', enhanced: '수정한 정리', edited: true })
  expect(f.store.meeting(id)?.transcriptionPending).toBeFalsy()
  await resumed.waitReady(id)
  const succeeded = vi.fn(async (_: RecordingFinalRequest) => true)
  const retry = f.create(succeeded, f.open())
  retry.retry(id)
  await retry.tick()
  expect(succeeded.mock.calls[0][0].rerunId).toBe(request.rerunId)
  retry.rerun(id)
  await retry.tick()
  expect(succeeded.mock.calls[1][0].rerunId).not.toBe(request.rerunId)
})

it('preserves the baseline at the moment of the rerun click across a queued edit and restart', async () => {
  const f = fixture(), id = f.meeting('done')
  f.audio(id, 'me.ogg')
  f.store.addSegments([{ meetingId: id, startMs: 5, endMs: 2300, track: 'me', speaker: '옛 표시', text: '원문' }])
  const original = f.store.segments(id, { hidden: true })
  const run = vi.fn(async (_: RecordingFinalRequest) => true)
  f.create(run).rerun(id)
  f.store.setSegmentSpeakers([{ id: original[0].id, speaker: '방금 수정한 이름' }])
  await f.create(run, f.open()).tick()
  expect(run.mock.calls[0][0].rerunBaseline).toEqual(original)
  expect(f.store.segments(id)[0].speaker).toBe('방금 수정한 이름')
})

it('can explicitly start a new version after a conflicting failed rerun with the newly edited transcript as baseline', async () => {
  const f = fixture(), id = f.meeting('done')
  f.audio(id, 'them.m4a')
  f.store.addSegments([{ meetingId: id, startMs: 0, endMs: 1100, text: '원문', speaker: null, track: 'them' }])
  const failed = vi.fn(async (_: RecordingFinalRequest) => { throw Error('녹취록이 편집되었습니다.') })
  const jobs = f.create(failed)
  jobs.rerun(id)
  await jobs.tick()
  const first = failed.mock.calls[0][0].rerunId
  f.store.setSegmentSpeakers([{ id: f.store.segments(id)[0].id, speaker: '새 이름' }])
  expect(jobs.rerunInfo(id).available).toBe(true)
  jobs.rerun(id)
  await jobs.tick()
  expect(failed.mock.calls[1][0].rerunId).not.toBe(first)
  expect(failed.mock.calls[1][0].rerunBaseline?.[0].speaker).toBe('새 이름')
})
