import { useEffect, useState } from 'react'
import type { GmailStatus } from '../../../shared/gmail'

export function GmailConnectionSettings() {
  const [state, setState] = useState<GmailStatus>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const api = window.yogurt.organizer.gmail
  const refresh = () => api.status().then(setState).catch(e => setError(String(e)))
  useEffect(() => { void refresh(); const onFocus = () => void refresh(); window.addEventListener('focus', onFocus); const timer = setInterval(() => void refresh(), 2000); return () => { window.removeEventListener('focus', onFocus); clearInterval(timer) } }, [])
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); await refresh() } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(e)) } finally { setBusy(false) } }
  const label = state?.connecting ? '브라우저에서 로그인 중' : state?.connected ? `${state.account || 'Google 계정'} · Gmail 연결됨` : state?.needsLogin ? 'Gmail 로그인 확인 필요' : 'Gmail 연결 안 됨'
  return <div className="settings-group gmail-settings" data-testid="gmail-settings">
    <div className="settings-row"><div className="settings-row-copy"><p className="settings-label">Gmail 연결</p><p className="settings-description" data-testid="gmail-connection-state">{label}</p></div></div>
    <div className="gmail-settings-note">
      <p>Google 계정으로 한 번 로그인하면, 회의·강의·영상 정리 중 필요한 메일을 Yogurt가 직접 검색하고 대조합니다.</p>
      <p>Google 계정 연결은 이 컴퓨터의 기본 브라우저에서 열립니다. Firefox·Safari·Chrome 등 운영체제에서 정한 브라우저를 그대로 사용합니다.</p>
      <p role="status">{state?.message}</p>
      {state && !state.configured && <p data-testid="gmail-registration-missing">배포용 Google 앱 등록 준비 중입니다. 등록된 빌드에서는 개인용 클라이언트 설정 없이 연결할 수 있습니다.</p>}
      <div className="organizer-actions">
        <button data-testid="gmail-connect" className="workspace-button primary" disabled={busy || !state?.configured || !state.storageAvailable || state.connecting} onClick={() => void act(() => api.connect())}>Google 계정 연결 · 기본 브라우저</button>
        {(state?.connected || state?.connecting || state?.needsLogin) && <button data-testid="gmail-disconnect" className="workspace-button" disabled={busy} onClick={() => void act(() => api.disconnect())}>연결 해제</button>}
        <button data-testid="gmail-open-browser" className="workspace-button" disabled={busy} onClick={() => void act(() => api.openBrowser())}>기본 브라우저에서 Gmail 열기</button>
      </div>
      <p>Gmail 열기는 웹페이지를 여는 기능입니다. 자동 검색 연결은 Google 계정 연결에서 읽기 권한 승인을 마쳐야 완료됩니다.</p>
      <p>연결 후 정리 준비 창에서 ‘연결된 Gmail’을 켜면 관련 메일을 검색하고 대조합니다. 사용한 내용은 선택한 AI에 전달됩니다. 인증 정보는 운영체제 보안 저장소로 암호화해 이 컴퓨터에 보관합니다.</p>
    </div>
    <details className="gmail-advanced" data-testid="gmail-advanced">
      <summary>개발자용 · 개인 OAuth 앱 설정</summary>
      <p>직접 등록한 Google Desktop OAuth 앱이 있을 때만 사용합니다. Testing 상태의 앱은 재인증이 7일마다 필요할 수 있습니다.</p>
      <button data-testid="gmail-import-client" className="workspace-button" disabled={busy || state?.connecting || state?.connected || state?.needsLogin} onClick={() => void act(() => api.importClient())}>{state?.clientSource === 'personal' ? '개인 OAuth 설정 변경' : '개인용 OAuth JSON 등록'}</button>
      <div className="organizer-actions"><button className="organizer-link" onClick={() => void act(() => api.guide())}>Google 앱 등록 안내</button><button className="organizer-link" onClick={() => void act(() => api.manageAccess())}>Google 계정의 연결 관리</button></div>
    </details>
    {error && <div className="settings-row"><p role="alert" className="organizer-error">{error}</p></div>}
  </div>
}
