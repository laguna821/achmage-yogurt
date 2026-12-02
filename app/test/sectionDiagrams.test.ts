import { describe, expect, it, vi } from 'vitest'
import { finishRecordDiagrams, finishDiagramSections, separateDiagrams, validDiagram } from '../src/main/notes/sectionDiagrams'
import { diagramOptions, diagramInstruction } from '../src/shared/diagrams'

const code = 'flowchart LR\n%% @caption: 논의 구조\n%% @alt: 원문에서 확인된 개념과 미확정 상태\nA["제안"] --- B["검토 중"]'
const broken = 'flowchart LR\n%% @caption: 논의 구조\n%% @alt: 미결정\nA -->'
const fence = '```mermaid\n' + code + '\n```'
const brokenFence = '```mermaid\n' + broken + '\n```'
const md = '## 개요\n\n논의했다.\n\n## 일정 검토\n\n아직 미정이다.\n\n## 확인이 필요한 사항\n\n날짜를 확인한다.'
const two = md.replace('## 확인이 필요한 사항', '## 역할 구분\n\n각자의 맡은 업무를 비교했다.\n\n## 확인이 필요한 사항')
const reply = (...diagrams: { id: string; code: string }[]) => JSON.stringify({ diagrams })
const targets = (prompt: string): string[] => JSON.parse(prompt.split('\nSECTIONS:')[1]).map((s: { id: string }) => s.id)

describe('common section diagram contract', () => {
  it('defaults to one per substantive section, supplements only diagrams, and preserves prose', async () => {
    const ask = vi.fn(async prompt => { expect(prompt).toContain('아직 미정이다.'); return reply({ id: 'S1', code }) })
    expect(await finishRecordDiagrams(md, undefined, ask)).toEqual({
      markdown: md.replace('아직 미정이다.', '아직 미정이다.\n\n' + fence), pending: [],
    })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(diagramOptions()).toEqual({ mode: 'sections', placement: 'after' })
  })

  it('moves an existing graph before text without another AI call and remains idempotent', async () => {
    const ask = vi.fn(), input = md.replace('아직 미정이다.', '아직 미정이다.\n\n' + fence)
    const opts = { mode: 'sections', placement: 'before' } as const
    const out = await finishRecordDiagrams(input, opts, ask)
    expect(out.markdown).toContain('## 일정 검토\n\n' + fence + '\n\n아직 미정이다.')
    expect(await finishRecordDiagrams(out.markdown, opts, ask)).toEqual(out)
    expect(ask).not.toHaveBeenCalled()
  })

  it('keeps auto optional and removes diagrams in off mode without stripping prose', async () => {
    const ask = vi.fn()
    expect((await finishRecordDiagrams(md, { mode: 'auto' }, ask)).markdown).toBe(md)
    const withGraphs = md.replace('아직 미정이다.', fence + '\n\n아직 미정이다.').replace('논의했다.', '논의했다.\n\n' + fence)
    expect((await finishRecordDiagrams(withGraphs, { mode: 'off' }, ask)).markdown).toBe(md)
    expect(ask).not.toHaveBeenCalled()
    expect(diagramInstruction({ mode: 'off' })).toContain('No Mermaid')
  })

  it('does not interpret headings or Mermaid fences nested inside a code example', async () => {
    const example = '````text\n## fake\n```mermaid\nNOT A GRAPH\n```\n````'
    expect(separateDiagrams(example)).toEqual({ prose: example, graphs: [] })
    expect((await finishRecordDiagrams('## 개요\n\n' + example, { mode: 'auto' }, vi.fn())).markdown).toContain(example)
  })

  it('keeps valid items when the reply mixes them with invalid IDs, syntax, nulls and duplicates', async () => {
    const ask = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ diagrams: [
        null, { id: 'unknown', code }, { id: 'S1', code }, { id: 'S1', code: broken }, { id: 'S2', code: broken },
      ] }))
      .mockResolvedValueOnce('{"diagrams": [')
    const out = await finishRecordDiagrams(two, undefined, ask)
    expect(ask.mock.calls.map(([p]) => targets(p))).toEqual([['S1', 'S2'], ['S2']])
    expect(out.pending).toEqual([{ id: 'S2', title: '역할 구분' }])
    expect(out.markdown).toBe(two.replace('아직 미정이다.', '아직 미정이다.\n\n' + fence))
    const retry = vi.fn(async (_prompt: string) => reply({ id: 'S2', code }))
    const finished = await finishRecordDiagrams(out.markdown, undefined, retry, undefined, out.pending)
    expect(finished.pending).toEqual([])
    expect(targets(retry.mock.calls[0][0])).toEqual(['S2'])
    expect(finished.markdown).toBe(out.markdown.replace('각자의 맡은 업무를 비교했다.', '각자의 맡은 업무를 비교했다.\n\n' + fence))
  })

  it('persists a failed optional diagram for retry after the invalid fence is removed', async () => {
    const options = { mode: 'auto', placement: 'before' } as const
    const unavailable = vi.fn(async () => { throw new Error('temporarily unavailable') })
    const out = await finishRecordDiagrams(two.replace('아직 미정이다.', '아직 미정이다.\n\n' + brokenFence), options, unavailable)
    expect(unavailable).toHaveBeenCalledTimes(2)
    expect(out).toEqual({ markdown: two, pending: [{ id: 'S1', title: '일정 검토' }] })
    const repaired = await finishRecordDiagrams(out.markdown, options, async () => reply({ id: 'S1', code }), undefined, out.pending)
    expect(repaired).toEqual({ markdown: two.replace('## 일정 검토\n\n', '## 일정 검토\n\n' + fence + '\n\n'), pending: [] })
  })

  it('retains a valid embedded graph, chooses one per required section and rejects unsafe or broken graphs', async () => {
    const ask = vi.fn()
    const output = await finishDiagramSections([{ id: 'topic1', title: '제안', body: '검토 중.\n\n' + fence + '\n\n' + brokenFence + '\n\n' + fence }], undefined, ask)
    expect(output.graphs).toEqual([[code]])
    expect(output.pending).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    expect(validDiagram(broken)).toBe(false)
    expect(validDiagram(code.replace('@alt: 원문에서 확인된 개념과 미확정 상태', '@alt: '))).toBe(false)
    expect(validDiagram(code + '\nclick A "https://example.com"')).toBe(false)
    expect(validDiagram(code)).toBe(true)
  })

  it('propagates cancellation without a second attempt', async () => {
    const controller = new AbortController()
    const ask = vi.fn(async () => {
      controller.abort(new Error('cancelled'))
      return reply({ id: 'S1', code })
    })
    await expect(finishRecordDiagrams(md, undefined, ask, controller.signal)).rejects.toThrow('cancelled')
    expect(ask).toHaveBeenCalledTimes(1)
  })
})
