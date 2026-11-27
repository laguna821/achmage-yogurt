import { useEffect, useState } from 'react'
import type { GmailStatus } from '../../../shared/gmail'

export function GmailConnectionSettings() {
  const [state, setState] = useState<GmailStatus>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const refresh = () => window.yogurt.organizer.gmail.status().then(setState).catch(e => setError(String(e)))
  useEffect(() => { void refresh(); const onFocus = () => void refresh(); window.addEventListener('focus', onFocus); return () => window.removeEventListener('focus', onFocus) }, [])
  useEffect(() => { if (!state?.connecting) return; const timer = setInterval(() => void refresh(), 2000); return () => clearInterval(timer) }, [state?.connecting])
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); await refresh() } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(e)) } finally { setBusy(false) } }
  const label = state?.connecting ? 'Google 로그인 중' : state?.connected ? `${state.account || 'Google 계정'} · 읽기 연결됨` : state?.needsLogin ? '다시 로그인 필요' : '자동 메일 검색 · 연결 안 됨'
  return <div className="settings-group gmail-settings" data-testid="gmail-settings">
    <div className="settings-row"><div className="settings-row-copy"><p className="settings-label">Gmail 자료 가져오기</p><p className="settings-description" data-testid="gmail-connection-state">{label}</p></div></div>
    <div className="settings-row"><div className="settings-row-copy"><p className="settings-label">브라우저에서 메일 선택</p><p className="settings-description">평소 사용하는 브라우저에서 Gmail을 열고 필요한 본문을 복사하세요. 기록의 ‘자료·정리 설정 → 메일 자료 추가’에서 붙여넣으면 됩니다. 브라우저의 기존 로그인을 그대로 사용합니다.</p></div><button className="workspace-button settings-action" data-testid="gmail-open-browser" disabled={busy} onClick={() => void act(() => window.yogurt.organizer.gmail.openBrowser())}>Gmail 열기</button></div>
    <div className="gmail-settings-note"><p>이 방법은 선택한 메일만 자료에 추가합니다. 자동 검색을 연결하는 것은 아닙니다.</p><p>추가한 메일은 이 컴퓨터에 저장되며, ‘정리 시작’을 누르면 선택한 AI에 정리 자료로 전달됩니다.</p></div>
    <details className="gmail-advanced" data-testid="gmail-advanced">
      <summary>고급 설정 · Gmail 자동 검색 연결</summary>
      <p>{state?.configured ? '등록한 개인용 Google 앱으로 연결합니다.' : '현재 배포본에는 간편 로그인용 Google 앱 등록이 없습니다. 자동 검색이 필요한 경우에만 개인용 Desktop OAuth 클라이언트 JSON을 등록하세요.'}</p>
      <p>연결하면 준비 창에서 메일을 검색하거나, 정리 중 남은 의문에 맞춰 관련 메일을 읽을 수 있습니다. 사용한 내용은 선택한 AI에 전달됩니다. Google 앱이 Testing 상태이면 Gmail 재인증이 7일마다 필요할 수 있습니다.</p>
      <p role="status">{state?.message}</p>
      <div className="organizer-actions">
        <button data-testid="gmail-import-client" className="workspace-button" disabled={busy || !state || state.connecting || state.connected || state.needsLogin} onClick={() => void act(() => window.yogurt.organizer.gmail.importClient())}>{state?.configured ? 'OAuth 설정 변경' : '개인용 OAuth JSON 등록'}</button>
        <button data-testid="gmail-connect" className="workspace-button primary" disabled={busy || !state?.configured || !state.storageAvailable || state.connecting} onClick={() => void act(() => window.yogurt.organizer.gmail.connect())}>{state?.connecting ? '브라우저에서 로그인 중…' : state?.connected || state?.needsLogin ? '다시 로그인' : 'Google 로그인'}</button>
        {(state?.connected || state?.connecting || state?.needsLogin || state?.configured) && <button data-testid="gmail-disconnect" className="workspace-button" disabled={busy} onClick={() => void act(() => window.yogurt.organizer.gmail.disconnect())}>{state?.connecting ? '로그인 취소' : '연결 해제'}</button>}
      </div>
      <div className="organizer-actions"><button className="organizer-link" onClick={() => void act(() => window.yogurt.organizer.gmail.guide())}>Google 앱 등록 안내</button><button className="organizer-link" onClick={() => void act(() => window.yogurt.organizer.gmail.manageAccess())}>Google 계정의 연결 관리</button></div>
    </details>
    {error && <div className="settings-row"><p role="alert" className="organizer-error">{error}</p></div>}
  </div>
}
