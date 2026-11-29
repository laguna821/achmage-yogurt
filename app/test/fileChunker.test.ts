import { describe, it, expect } from 'vitest'
import { fileChunker } from '../src/main/asr/fileChunker'
import type { Chunk } from '../src/main/asr/chunker'
import { createPipeline } from '../src/main/asr/pipeline'
import { feedRecording } from '../src/main/asr/backfill'
import { decodeArgs } from '../src/main/imports/tools'

describe('file transcription retains bounded original audio', () => {
  it('retains quiet audio, long silence and a sub-frame tail without gaps or duplicates', () => {
    const input = Float32Array.from({ length: 16000 * 87 + 137 }, (_, i) => i < 16000 * 30 ? 0.0001 : i < 16000 * 40 ? 0 : Math.sin(i) * 0.03)
    const chunks: Chunk[] = [], cut = fileChunker(c => chunks.push(c))
    for (let i = 0; i < input.length; i += 7777) cut.push('them', i / 16, input.slice(i, i + 7777))
    cut.flush()
    let at = 0
    for (const c of chunks) {
      expect(c.startMs).toBe(at / 16)
      expect(c.samples.length).toBeLessThanOrEqual(28 * 16000)
      expect(Buffer.from(c.samples.buffer, c.samples.byteOffset, c.samples.byteLength).equals(
        Buffer.from(input.buffer, input.byteOffset + at * 4, c.samples.byteLength),
      )).toBe(true)
      expect(c.clearMs).toBeUndefined()
      at += c.samples.length
    }
    expect(at).toBe(input.length)
    expect(chunks.length).toBeLessThan(5)
    cut.flush(); expect(chunks.length).toBe(4)
  })
  it('cuts at a quiet boundary and keeps track offsets after a discontinuity', () => {
    const input = new Float32Array(28 * 16000).fill(0.5)
    input.fill(0, 26.5 * 16000, 26.7 * 16000)
    const chunks: Chunk[] = [], cut = fileChunker(c => chunks.push(c))
    cut.push('them', 1000, input)
    expect(chunks[0].samples.length / 16000).toBe(26.6)
    cut.push('them', 40000, new Float32Array(123))
    cut.push('me', 5000, new Float32Array(321))
    cut.flush()
    expect(chunks.filter(c => c.track === 'them').map(c => c.startMs)).toEqual([1000, 27600, 40000])
    expect(chunks.find(c => c.track === 'me')?.startMs).toBe(5000)
  })
  it('decodes the original video audio with accurate selected-range timestamps', () => {
    const args = decodeArgs('/original/video.mkv', { start: 90, end: 125 })
    expect(args).toContain('/original/video.mkv')
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '90', '-t', '35'])
    expect(args.slice(args.indexOf('-map'), args.indexOf('-map') + 2)).toEqual(['-map', '0:a:0'])
    expect(args).not.toContain('libopus')
    expect(() => decodeArgs('x', { start: 9, end: 8 })).toThrow()
    expect(() => decodeArgs('x', { start: NaN })).toThrow()
  })
})


it('file pipeline backpressure preserves faint samples and the tail through asynchronous transcription', async () => {
  const input = new Float32Array(16_000 * 181 + 73).fill(0.0001)
  const chunks: Chunk[] = [], warnings: string[] = []
  let partials = 0
  const pipeline = createPipeline({ meetingId: 'file', fileMode: true,
    transcribe: async c => { await new Promise(r => setTimeout(r, 1)); chunks.push(c); return [] },
    save: () => {}, emit: () => {}, emitPartial: () => { partials++ }, onWarn: w => warnings.push(w),
  })
  async function* audio() { for (let i=0;i<input.length;i+=12345) yield input.subarray(i,i+12345) }
  const ms = await feedRecording({ tracks: { them: audio() }, push: (t,ms,x)=>pipeline.push(t,ms,x),
    backlogMs:()=>pipeline.backlogMs(), wait:()=>new Promise(r=>setTimeout(r,1)),
  })
  await pipeline.finish()
  expect(ms).toBe(input.length / 16)
  expect(chunks.reduce((n,c)=>n+c.samples.length,0)).toBe(input.length)
  expect(chunks.at(-1)!.startMs + chunks.at(-1)!.samples.length/16).toBe(ms)
  expect(warnings).toEqual([])
  expect(partials).toBe(0)
})
