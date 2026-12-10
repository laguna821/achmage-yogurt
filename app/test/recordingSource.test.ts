import { afterEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { retainedSource, openRetainedSource } from '../src/main/asr/recordingSource'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yogurt-rerun-source-'))
  roots.push(root)
  const dir = join(root, 'meeting')
  mkdirSync(dir)
  const put = (name: string, body = 'recorded content') => {
    const file = join(dir, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body)
    return file
  }
  const find = () => retainedSource(dir, ['ogg', 'm4a', 'wav'])
  return { root, dir, put, find }
}

it('uses both joined native tracks after an append to an imported recording', () => {
  const f = fixture()
  f.put('import-source.json', '{}')
  f.put('original/0-first.mp3')
  const them = f.put('them.ogg'), me = f.put('me.ogg')
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ file: me, direct: true, sourceTracks: { me, them } })
})

it.each(['0-local.MP3', 'plaud-preserved.m4a'])('prefers retained %s to converted playback', name => {
  const f = fixture()
  f.put('import-source.json', '{}')
  f.put('them.ogg')
  const file = f.put('original/' + name)
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ file, direct: false })
})

it('preserves the original YouTube crop once, including a retained video or already clipped playback', () => {
  const f = fixture()
  f.put('import-source.json', JSON.stringify({ url: 'https://youtu.be/abcdefghijk', start: 2.125, end: 7.5 }))
  const raw = f.put('original/youtube.webm'), video = f.put('video/media/source.mkv'), clipped = f.put('them.ogg')
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ file: raw, direct: false, range: { start: 2.125, end: 7.5 } })
  rmSync(raw)
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ file: video, direct: false, range: { start: 2.125, end: 7.5 } })
  rmSync(video)
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ file: clipped, direct: false })
})

it('uses the saved import selection before a subsequently configured video workspace and recovers a legacy selection from video metadata', () => {
  const f = fixture(), file = f.put('video/media/source.webm')
  f.put('video/state.json', JSON.stringify({ metadata: { startMs: 2100, endMs: 2800 } }))
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ direct: false, file, range: { start: 2.1, end: 2.8 } })
  f.put('import-source.json', JSON.stringify({ url: 'https://youtu.be/abcdefghijk', start: 0 }))
  expect(openRetainedSource(f.dir, f.find()!)).toEqual({ direct: false, file })
})

it('keeps caption-only, partial, and out-of-meeting files ineligible', () => {
  const f = fixture()
  f.put('import-source.json', JSON.stringify({ url: 'https://youtu.be/abcdefghijk', assets: [{ name: '../outside.mp3' }] }))
  f.put('original/youtube.ko.vtt')
  f.put('original/youtube.webm.part')
  const outside = join(f.root, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, '0-regular.mp3'), 'outside')
  if (process.platform !== 'win32') symlinkSync(join(outside, '0-regular.mp3'), join(f.dir, 'original', '0-symlink.mp3'))
  expect(f.find()).toBeUndefined()
  f.put('original/0-regular.mp3')
  const plan = f.find()!
  rmSync(join(f.dir, 'original'), { recursive: true })
  symlinkSync(outside, join(f.dir, 'original'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(f.find()).toBeUndefined()
  expect(() => openRetainedSource(f.dir, plan)).toThrow()
})
