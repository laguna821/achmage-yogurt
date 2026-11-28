import { useEffect, useState } from 'react'
import type { GmailStatus } from '../../../shared/gmail'

export function GmailConnectionSettings() {
  const [state, setState] = useState<GmailStatus>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const api = window.yogurt.organizer.gmail
  const refresh = () => api.status().then(setState).catch(e => setError(String(e)))
  useEffect(() => { void refresh(); const onFocus = () => void refresh(); window.addEventListener('focus', onFocus); const timer = setInterval(() => void refresh(), 2000); return () => { window.removeEventListener('focus', onFocus); clearInterval(timer) } }, [])
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); await refresh() } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(e)) } finally { setBusy(false) } }
  const label = state?.checking ? 'Gmail 연결 확인 중' : state?.connecting ? '브라우저에서 로그인 중' : state?.connected ? `${state.account || 'Google 계정'} · Gmail 연결됨` : state?.needsLogin ? 'Gmail 로그인 확인 필요' : 'Gmail 연결 안 됨'
  const oauth = state?.oauth
  return <div className="settings-group gmail-settings" data-testid="gmail-settings">
    <div className="settings-row"><div className="settings-row-copy"><p className="settings-label">Gmail 연결</p><p className="settings-description" data-testid="gmail-connection-state">{label}</p></div></div>
    <div className="gmail-settings-note">
      <p>Google 계정으로 한 번 로그인하면, 회의·강의·영상 정리 중 필요한 메일을 Yogurt가 직접 검색하고 대조합니다.</p>
      <p>연결을 누르면 Yogurt 전용 브라우저가 열립니다. 로그인 후 받은편지함이 보이면 그 창을 닫으세요. 저장된 로그인으로 검색 화면을 확인한 뒤 연결이 완료됩니다.</p>
      <p role="status">{state?.message}</p>
      <div className="organizer-actions">
        <button data-testid="gmail-browser-connect" className="workspace-button primary" disabled={busy || !state || state.connecting} onClick={() => void act(() => api.connectBrowser())}>{state?.connected ? 'Gmail 다시 연결' : 'Gmail 연결'}</button>
        {state?.method === 'browser' && <button data-testid="gmail-browser-verify" className="workspace-button" disabled={busy || state.connecting || !state.browserAvailable} onClick={() => void act(() => api.verifyBrowser())}>연결 확인</button>}
        {(state?.connected || state?.connecting || state?.needsLogin) && <button data-testid="gmail-disconnect" className="workspace-button" disabled={busy} onClick={() => void act(() => api.disconnect())}>연결 해제</button>}
      </div>
      {state?.method === 'browser' && !state.browserAvailable && <p>Chrome 또는 Edge를 찾지 못했습니다. 설치된 브라우저 실행 파일을 아래에서 선택하세요.</p>}
      <p>정리 준비 창에서 ‘연결된 Gmail’을 켜면 관련 메일을 자동 대조합니다. 검색해 추가한 내용과 자동 대조에 사용한 내용은 선택한 AI에 전달됩니다. Gmail 화면에서 메일을 읽으므로 읽음 상태가 바뀔 수 있습니다.</p>
      <p>로그인은 이 컴퓨터의 전용 브라우저 프로필에 보관합니다. 연결 해제 시 해당 프로필을 삭제합니다. 다른 브라우저의 로그인 정보는 가져오지 않습니다. Google에서 재인증을 요구하면 다시 연결해야 합니다.</p>
    </div>
    <details className="gmail-advanced" data-testid="gmail-advanced">
      <summary>고급 설정 · 브라우저 선택 / Gmail API</summary>
      <div className="organizer-actions"><button className="workspace-button" disabled={busy || state?.connecting || state?.connected} onClick={() => void act(() => api.chooseBrowser())}>브라우저 실행 파일 선택</button></div>
      <p>기본 연결에는 OAuth JSON이 필요하지 않습니다. 개인용 Google Desktop OAuth 앱이 있는 경우에는 Gmail API를 선택할 수도 있습니다.</p>
      <p>Gmail API는 읽기 권한만 요청합니다. Google 앱이 Testing 상태이면 Gmail 재인증이 7일마다 필요할 수 있습니다.</p>
      <p>{oauth?.message}</p>
      <div className="organizer-actions">
        <button data-testid="gmail-import-client" className="workspace-button" disabled={busy || oauth?.connecting || oauth?.connected || oauth?.needsLogin} onClick={() => void act(() => api.importClient())}>{oauth?.configured ? 'OAuth 설정 변경' : '개인용 OAuth JSON 등록'}</button>
        <button data-testid="gmail-connect" className="workspace-button" disabled={busy || !oauth?.configured || !oauth.storageAvailable || state?.connecting} onClick={() => void act(() => api.connect())}>Gmail API로 연결</button>
      </div>
      <div className="organizer-actions"><button className="organizer-link" onClick={() => void act(() => api.guide())}>Google 앱 등록 안내</button><button className="organizer-link" onClick={() => void act(() => api.manageAccess())}>Google 계정의 연결 관리</button></div>
    </details>
    {error && <div className="settings-row"><p role="alert" className="organizer-error">{error}</p></div>}
  </div>
}
