import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { IphoneInbox } from '../src/main/iphone/inbox'
import type { ImportJob, ImportRequest } from '../src/shared/imports'
import type { NoteStatus } from '../src/shared/types'

vi.mock('../src/main/imports/tools', () => ({
  mediaTool: (name: string) => name,
  command: vi.fn(async () => '{"streams":[{"codec_type":"audio"}],"format":{"duration":"1.52"}}'),
}))

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))

function box(type: string, text: string) {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(8 + text.length)
  return Buffer.concat([size, Buffer.from(type + text)])
}
const audio = Buffer.concat([box('ftyp', 'M4A '), box('moov', 'index'), box('mdat', 'payload')])

it('waits for a complete sync, keeps one receipt across restart, and queues one import only on request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yogurt-iphone-'))
  roots.push(root)
  const folder = join(root, 'dropbox')
  mkdirSync(folder)
  const file = join(folder, '시험 녹음--ay-123456789.m4a')
  writeFileSync(file, audio.subarray(0, -2))
  const jobs: ImportJob[] = []
  const add = vi.fn((request: ImportRequest): ImportJob => {
    const job: ImportJob = {
      id: 'job-1', title: request.title!, stage: 'queued', files: [], message: '',
      createdAt: 0, updatedAt: 0, externalSource: request.externalSource,
    }
    jobs.push(job)
    return job
  })
  let now = 0
  let usable = true
  let noteStatus: NoteStatus = 'idle'
  const options = {
    root, imports: { add, list: () => jobs, retry: vi.fn(), usable: () => usable },
    notesStatus: () => noteStatus, organize: vi.fn(async () => {}), changed: () => {},
    clock: () => now,
  }
  const first = new IphoneInbox(options)
  first.configure(folder, false)
  await first.scan()
  now += 5000
  await first.scan()
  expect(first.state.recordings).toHaveLength(0)
  expect(first.state.pending).toBe(1)
  writeFileSync(file, audio)
  await first.scan()
  now += 5000
  await first.scan()
  const [receipt] = first.state.recordings
  expect(receipt).toMatchObject({ title: '시험 녹음', status: 'received', durationMs: 1520 })
  expect(readFileSync(join(first.playbackDir(receipt.id)!, 'them.m4a'))).toEqual(audio)
  expect(add).not.toHaveBeenCalled()
  first.close()

  const reopened = new IphoneInbox(options)
  reopened.configure(folder, false)
  writeFileSync(join(folder, '다시 공유.m4a'), audio)
  await reopened.scan()
  now += 5000
  await reopened.scan()
  expect(reopened.state.recordings.map(item => item.id)).toEqual([receipt.id])
  await Promise.all([reopened.process(receipt.id), reopened.process(receipt.id)])
  expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    externalSource: { provider: 'iphone', id: receipt.id }, autoOrganize: true,
  }))
  jobs[0].meetingId = 'record-1'
  jobs[0].stage = 'done'
  expect(reopened.state.recordings[0].status).toBe('transcribed')
  noteStatus = 'writing'
  expect(reopened.state.recordings[0].status).toBe('organizing')
  noteStatus = 'done'
  expect(reopened.state.recordings[0].status).toBe('done')
  usable = false
  expect(reopened.state.recordings).toHaveLength(0)
  await expect(reopened.process(receipt.id)).rejects.toThrow('휴지통')
  expect(readFileSync(file)).toEqual(audio)
  reopened.close()
})
