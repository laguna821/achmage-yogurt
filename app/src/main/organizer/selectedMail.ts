import { createHash } from 'node:crypto'
import type { Evidence } from '../../shared/organizer'

export function selectedMailEvidence(input: unknown): Evidence {
  const m = input as { title?: unknown; text?: unknown; url?: unknown } | null
  if (!m || typeof m.text !== 'string' || !m.text.trim() || m.text.length > 30_000) throw new Error('메일 본문을 30,000자 이내로 붙여넣으세요.')
  if (typeof m.title !== 'string' || m.title.length > 300) throw new Error('메일 제목은 300자까지 입력할 수 있습니다.')
  if (m.url !== undefined && (typeof m.url !== 'string' || m.url.length > 2048)) throw new Error('Gmail 메일 주소를 확인하세요.')
  const url = typeof m.url === 'string' ? m.url.trim() : ''
  if (url) {
    let parsed: URL
    try { parsed = new URL(url) } catch { throw new Error('https://mail.google.com 으로 시작하는 메일 주소를 넣으세요.') }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'mail.google.com' || parsed.username || parsed.password || parsed.port) throw new Error('Gmail 메일 주소만 넣을 수 있습니다.')
  }
  const title = m.title.trim() || '직접 선택한 메일'
  const text = `사용자가 선택해 붙여넣은 메일 (자동 검색 결과 아님)\n제목: ${title}\n${m.text.trim()}`
  const revision = createHash('sha256').update(text).digest('hex')
  return { id: '', provider: 'mail', title, text, locator: url || `selected-mail:${revision}`, revision, issueIds: [] }
}
