import { useState } from 'react'
import type { GmailStatus, SelectedMail } from '../../../shared/gmail'

export function MailContext({ status, busy, action, attach, search, settings }: {
  status?: GmailStatus; busy: boolean
  action: (fn: () => Promise<unknown>) => Promise<void>
  attach: (mail: SelectedMail) => Promise<void>
  search: (query: string) => Promise<void>
  settings: () => Promise<unknown>
}) {
  const [mail, setMail] = useState<SelectedMail>({ title: '', text: '', url: '' }), [query, setQuery] = useState('')
  return <details className="mail-context" data-testid="mail-context">
    <summary>Gmail에서 관련 메일 찾기 <span>· {status?.connected ? '연결됨' : '연결 필요'}</span></summary>
        {status?.connected ? <div className="mail-search-connected"><p>연결된 Gmail에서 직접 검색 · {status.account}</p><div className="organizer-mail-search"><input aria-label="관련 메일 검색어" value={query} maxLength={400} disabled={busy} onChange={e => setQuery(e.target.value)} placeholder="예: after:2026/11/01 미디어스쿨 워크숍" /><button className="workspace-button" disabled={busy || !query.trim()} onClick={() => void action(() => search(query))}>관련 메일 최대 3건 가져오기</button></div></div>
      : <p className="mail-consent">자동 검색은 연결되지 않았습니다. <button className="organizer-link" disabled={busy} onClick={() => void action(settings)}>Gmail 연결 설정</button></p>}
    <p>연결된 Gmail을 사용하도록 선택하면 정리 중 필요한 메일을 자동으로 찾습니다. 미리 특정 메일을 추가하려면 검색어를 입력하세요.</p>
    <details data-testid="mail-manual"><summary>메일 본문 직접 첨부 (선택)</summary>
    <p>1. Gmail에서 필요한 메일을 열고 본문을 복사하세요. 발신자와 날짜를 함께 넣으면 더 정확합니다.</p>
    <button className="workspace-button" disabled={busy} onClick={() => void action(() => window.yogurt.organizer.gmail.openBrowser())}>브라우저에서 Gmail 열기</button>
    <p>2. 아래 내용을 확인한 다음 ‘이 메일을 자료에 추가’를 누르세요.</p>
    <div className="organizer-form-grid">
      <label>메일 제목<input data-testid="mail-title" value={mail.title} maxLength={300} disabled={busy} onChange={e => setMail({ ...mail, title: e.target.value })} placeholder="예: 11월 연구 회의 안내" /></label>
      <label>원본 메일 링크 <span>(선택)</span><input data-testid="mail-url" value={mail.url} maxLength={2048} disabled={busy} onChange={e => setMail({ ...mail, url: e.target.value })} placeholder="https://mail.google.com/…" /></label>
    </div>
    <label>메일 본문<textarea data-testid="mail-text" value={mail.text} maxLength={30000} rows={6} disabled={busy} onChange={e => setMail({ ...mail, text: e.target.value })} placeholder="복사한 메일을 여기에 붙여넣으세요. 파일로 내보낸 메일(.eml)은 위쪽 파일 첨부로 넣을 수 있습니다." /></label>
    <p className="mail-consent">{mail.text.length.toLocaleString()} / 30,000자 · 추가한 메일은 이 기록에 저장되며, 정리를 시작하면 선택한 AI에 전달됩니다.</p>
    <button data-testid="mail-add" className="workspace-button" disabled={busy || !mail.text.trim()} onClick={() => void action(async () => { await attach(mail); setMail({ title: '', text: '', url: '' }) })}>이 메일을 자료에 추가</button>

    </details>
  </details>
}
