import { describe, expect, it, vi } from 'vitest'
import { finishRecordDiagrams, finishDiagramSections, separateDiagrams, validDiagram } from '../src/main/notes/sectionDiagrams'
import { diagramOptions, diagramInstruction } from '../src/shared/diagrams'
const code = 'flowchart LR\n%% @caption: 논의 구조\n%% @alt: 원문에서 확인된 개념과 미확정 상태\nA["제안"] --- B["검토 중"]'
const fence = '```mermaid\n' + code + '\n```'
const md = '## 개요\n\n논의했다.\n\n## 일정 검토\n\n아직 미정이다.\n\n## 확인이 필요한 사항\n\n날짜를 확인한다.'
describe('common section diagram contract', () => {
  it('defaults to one per substantive section, supplements only diagrams, and preserves prose', async () => {
    const ask = vi.fn(async prompt => { expect(prompt).toContain('아직 미정이다.'); return JSON.stringify({diagrams:[{id:'S1',code}]}) })
    const out = await finishRecordDiagrams(md, undefined, ask)
    expect(out).toBe(md.replace('아직 미정이다.', '아직 미정이다.\n\n' + fence)); expect(ask).toHaveBeenCalledTimes(1)
    expect(diagramOptions()).toEqual({mode:'sections',placement:'after'})
  })
  it('moves an existing graph before text without another AI call and remains idempotent', async () => {
    const ask = vi.fn(), input = md.replace('아직 미정이다.', '아직 미정이다.\n\n' + fence)
    const opts = {mode:'sections',placement:'before'} as const
    const out = await finishRecordDiagrams(input, opts, ask)
    expect(out).toContain('## 일정 검토\n\n' + fence + '\n\n아직 미정이다.')
    expect(await finishRecordDiagrams(out, opts, ask)).toBe(out); expect(ask).not.toHaveBeenCalled()
  })
  it('auto leaves empty sections alone; off strips graphs without stripping their prose', async () => {
    const ask = vi.fn()
    expect(await finishRecordDiagrams(md,{mode:'auto',placement:'after'},ask)).toBe(md)
    expect(await finishRecordDiagrams(md.replace('아직 미정이다.',fence+'\n\n아직 미정이다.'),{mode:'off',placement:'after'},ask)).toBe(md)
    expect(ask).not.toHaveBeenCalled(); expect(diagramInstruction({mode:'off'})).toContain('No Mermaid')
  })
  it('does not interpret headings or Mermaid fences nested inside a code example', async () => {
    const example = '````text\n## fake\n```mermaid\nNOT A GRAPH\n```\n````'
    expect(separateDiagrams(example)).toEqual({prose:example,graphs:[]})
    expect(await finishRecordDiagrams('## 개요\n\n'+example,{mode:'auto',placement:'after'},vi.fn())).toContain(example)
  })
  it('rejects missing/invalid IDs or invalid graphs after one bounded supplement', async () => {
    const ask=vi.fn(async()=>JSON.stringify({diagrams:[{id:'S2',code}]}))
    await expect(finishRecordDiagrams(md,undefined,ask)).rejects.toThrow('절 대응');expect(ask).toHaveBeenCalledTimes(1)
    expect(validDiagram('flowchart LR\n%% @caption: 논의 구조\n%% @alt: 원문에서 확인된 개념과 미확정 상태\nA -->')).toBe(false)
    expect(validDiagram(code+'\nclick A "https://example.com"')).toBe(false)
    expect(validDiagram(code)).toBe(true)
  })
  it('repairs broken graphs and collapses multiple diagrams to one without changing section text', async () => {
    const ask=vi.fn(async()=>JSON.stringify({diagrams:[{id:'topic1',code}]}))
    const output=await finishDiagramSections([{id:'topic1',title:'제안',body:'검토 중.\n\n'+fence+'\n\n'+fence}],undefined,ask)
    expect(output).toEqual(['검토 중.\n\n'+fence]); expect(ask).toHaveBeenCalledTimes(1)
  })
})
