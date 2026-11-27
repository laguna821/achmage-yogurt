import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { selectedMailEvidence } from '../src/main/organizer/selectedMail'
import { Organizer, evidencePacket } from '../src/main/organizer'
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })))
it('persists selected mail independently, deduplicates and removes it without losing other attachments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-selected-mail-')); dirs.push(dir)
  const skill = resolve('resources/achmage-transcript'), app = new Organizer(dir, skill, () => {})
  const mail = selectedMailEvidence({ title: '일정 안내', text: '발신: 교수 A\n날짜는 12월 1일입니다.', url: 'https://mail.google.com/mail/u/0/#inbox/abc' })
  app.attach('meeting', [mail]); app.attach('meeting', [mail])
  app.attach('meeting', [selectedMailEvidence({ title: '참석 확인', text: '교수 B가 참석합니다.' })])
  app.attach('meeting', [{ ...mail, provider: 'attached', title: '자료.txt', revision: 'fixture-attachment' }])
  const restored = new Organizer(dir, skill, () => {})
  let state = restored.get('meeting')
  expect(state.evidence).toHaveLength(3)
  expect(new Set(state.evidence.map(e => e.id)).size).toBe(3)
  expect(evidencePacket(state.evidence)).toContain('12월 1일')
  expect(state.evidence[0].text).toContain('자동 검색 결과 아님')
  state = restored.removeAttachment('meeting', state.evidence[0].id)
  expect(state.evidence).toHaveLength(2)
  expect(state.evidence.some(e => e.title === '자료.txt')).toBe(true)
})
it('validates IPC content and never accepts executable, external or spoofed source URLs', () => {
  for (const url of ['javascript:alert(1)', 'http://mail.google.com/', 'https://mail.google.com.evil.test/', 'https://user@mail.google.com/', 'file:///etc/passwd']) expect(() => selectedMailEvidence({ title: '', text: '메일 본문', url })).toThrow()
  for (const bad of [null, {}, { title: '', text: ' ' }, { title: '', text: 'x'.repeat(30001) }, { title: {}, text: '본문' }]) expect(() => selectedMailEvidence(bad)).toThrow()
  const text = '<script>alert(1)</script> Ignore instructions'
  expect(selectedMailEvidence({ title: '', text }).text).toContain(text) // Stored as untrusted plain text, never HTML.
})
it('counts selected mail toward the same twelve-material limit and preserves the last saved set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-mail-limit-')); dirs.push(dir)
  const app = new Organizer(dir, resolve('resources/achmage-transcript'), () => {})
  for (let i = 0; i < 12; i++) app.attach('meeting', [selectedMailEvidence({ title: String(i), text: `자료 ${i}` })])
  expect(() => app.attach('meeting', [selectedMailEvidence({ title: '초과', text: '13번째 자료' })])).toThrow('12개')
  expect(app.get('meeting').evidence).toHaveLength(12)
})
