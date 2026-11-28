import { useEffect, useState } from 'react'
import type { GmailStatus } from '../../../shared/gmail'

export function GmailConnectionSettings() {
  const [state, setState] = useState<GmailStatus>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const api = window.yogurt.organizer.gmail
  const refresh = () => api.status().then(setState).catch(e => setError(String(e)))
  useEffect(() => { void refresh(); const onFocus = () => void refresh(); window.addEventListener('focus', onFocus); const timer = setInterval(() => void refresh(), 2000); return () => { window.removeEventListener('focus', onFocus); clearInterval(timer) } }, [])
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); await refresh() } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(e)) } finally { setBusy(false) } }
  const label = state?.browserLoginOpen ? 'Google 로그인 대기 중' : state?.checking ? '메일 연결 확인 중' : state?.connected ? `${state.account || 'Google 계정'} · Gmail 연결됨` : state?.needsLogin ? 'Gmail 로그인 확인 필요' : 'Gmail 연결 안 됨'
  return <div className="settings-group gmail-settings" data-testid="gmail-settings">
    <div className="settings-row"><div className="settings-row-copy"><p className="settings-label">Gmail 연결</p><p className="settings-description" data-testid="gmail-connection-state">{label}</p></div></div>
    <div className="gmail-settings-note">
      <p>Google에 한 번 로그인하면 회의·강의·영상 정리 중 관련 메일을 Yogurt가 검색하고 대조합니다.</p>
      <ol data-testid="gmail-login-steps"><li>아래 ‘Gmail 연결’을 누릅니다.</li><li>열린 Yogurt용 브라우저에서 Google에 로그인합니다.</li><li>받은편지함이 보이면 그 창을 닫습니다. Yogurt가 연결을 확인합니다.</li></ol>
      <p role="status">{state?.message}</p>
      <div className="organizer-actions">
        <button data-testid="gmail-connect" className="workspace-button primary" disabled={busy || !state?.browserAvailable || state.connecting} onClick={() => void act(() => api.connect())}>{state?.connected ? 'Gmail 로그인 관리' : state?.needsLogin ? 'Gmail 다시 로그인' : 'Gmail 연결'}</button>
        {state?.browserAvailable && <button data-testid="gmail-verify" className="workspace-button" disabled={busy || state.connecting} onClick={() => void act(() => api.verify())}>연결 확인</button>}
        {(state?.connected || state?.connecting || state?.needsLogin) && <button data-testid="gmail-disconnect" className="workspace-button" disabled={busy} onClick={() => void act(() => api.disconnect())}>연결 해제</button>}
        {state && !state.browserAvailable && <button data-testid="gmail-install-browser" className="workspace-button" disabled={busy} onClick={() => void act(() => api.installBrowser())}>로그인용 Chrome 설치</button>}
      </div>
      <p>로그인 상태는 이 컴퓨터의 Yogurt 전용 브라우저에 저장됩니다. 연결 후 정리 준비 창에서 ‘연결된 Gmail’을 켜면 관련 메일을 찾습니다.</p>
      <p>검색해 사용한 메일 내용은 설정된 AI에 전달됩니다. 연결 해제 시 Yogurt에 저장된 브라우저 로그인 정보를 삭제합니다.</p>
    </div>
    {error && <div className="settings-row"><p role="alert" className="organizer-error">{error}</p></div>}
  </div>
}
