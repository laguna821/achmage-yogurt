import { useEffect, useState } from 'react'
import { Copy, FolderOpen, QrCode, RefreshCw, Smartphone } from 'lucide-react'
import { renderSVG } from 'uqr'
import type { IphoneInboxState, IphoneRecording, IphoneSetupLink } from '../../../shared/iphoneInbox'

function useIphoneInbox() {
  const [state, setState] = useState<IphoneInboxState>()
  useEffect(() => {
    const api = window.yogurt.iphoneInbox
    if (!api) return
    let active = true
    let revision = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      const next = ++revision
      void api.state().then(value => {
        if (active && next === revision) setState(value)
      }).catch(() => {})
    }
    const refresh = () => {
      if (timer) return
      timer = setTimeout(() => { timer = undefined; load() }, 60)
    }
    const off = [
      api.onChange(refresh), window.yogurt.notes.onChange(refresh),
      window.yogurt.imports.onChange(refresh), window.yogurt.meetings.onChange(refresh),
    ]
    load()
    return () => {
      active = false
      clearTimeout(timer)
      off.forEach(unsubscribe => unsubscribe())
    }
  }, [])
  return state
}

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

export function IphoneRecordingSettings() {
  const state = useIphoneInbox()
  const [link, setLink] = useState<IphoneSetupLink>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const api = window.yogurt.iphoneInbox
  useEffect(() => {
    if (!link) return
    const timer = setTimeout(() => setLink(undefined), Math.max(0, link.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [link])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try { await action() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }
  const qr = link ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderSVG(link.url, { ecc: 'M', border: 4 })) : undefined

  return <>
    <h2 className="settings-section-heading">아이폰 녹음</h2>
    <div className="settings-group iphone-settings">
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">Dropbox 녹음 폴더</p>
          {state?.folder
            ? <p className="settings-description iphone-folder" data-testid="iphone-folder">{state.folder}</p>
            : <p className="settings-description">Dropbox에 전용 폴더를 만들고 여기와 아이폰에 같은 폴더를 지정하세요.</p>}
        </div>
        <button type="button" className="workspace-button" disabled={!state || busy} onClick={() => void run(api.chooseFolder)}>
          <FolderOpen size={15} />{state?.folder ? '폴더 변경' : '폴더 선택'}
        </button>
        {state?.folder && <button type="button" className="workspace-button" disabled={busy} onClick={() => void run(api.disconnect)}>연결 해제</button>}
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">단축어 설치</p>
          <p className="settings-description">같은 네트워크에 연결한 아이폰 카메라로 QR을 찍고 단축어를 추가하세요.</p>
        </div>
        <button type="button" className="workspace-button" disabled={!state || busy}
          onClick={() => void run(async () => { setCopied(false); setLink(await api.setupLink()) })}>
          <QrCode size={15} />{link ? 'QR 다시 보기' : '설치 QR 보기'}
        </button>
      </div>
      {link && <div className="iphone-qr" data-testid="iphone-qr">
        <img src={qr} width="168" height="168" alt="아이폰 녹음 단축어 설치 QR" />
        <div>
          <p>{link.installable ? '아이폰에서 단축어 파일을 열고 각각 추가하세요.' : '단축어를 만드는 안내를 아이폰에서 엽니다.'}</p>
          <p>이 주소는 10분 동안 작동합니다.</p>
          <button type="button" className="workspace-button" onClick={() => void run(async () => {
            await navigator.clipboard.writeText(link.url)
            setCopied(true)
          })}><Copy size={14} />{copied ? '복사됨' : '설치 주소 복사'}</button>
        </div>
      </div>}
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">받으면 자동으로 전사·정리</p>
          <p className="settings-description">새로 받은 녹음을 전사한 뒤 설정한 AI로 정리합니다. AI 정리는 연결한 서비스의 사용량을 씁니다.</p>
        </div>
        <button type="button" role="switch" aria-label="받으면 자동으로 전사·정리"
          aria-checked={state?.autoOrganize === true} disabled={!state?.folder || busy}
          className="settings-toggle" onClick={() => void run(() => api.setAutoOrganize(!state?.autoOrganize))}>
          <span className="settings-toggle-knob" />
        </button>
      </div>
    </div>
    {error && <p className="import-error" role="alert">{error}</p>}
  </>
}

const statusLabels: Record<IphoneRecording['status'], string> = {
  received: '원음 수신 완료',
  transcribing: '전사 작업 중',
  transcribed: '전사 완료',
  organizing: 'AI 정리 중',
  done: '정리 완료',
  'asr-error': '전사 중단',
  'organize-error': '정리 확인 필요',
}
const commands: Partial<Record<IphoneRecording['status'], string>> = {
  received: '전사 + 정리',
  'asr-error': '전사 다시 시작',
  transcribed: '정리 시작',
  'organize-error': '정리 다시 시작',
}

export function IphoneInboxWorkspace({ open }: { open: (id: string) => void }) {
  const state = useIphoneInbox()
  const [error, setError] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [show, setShow] = useState(8)
  if (!state || !state.folder && !state.recordings.length) return null
  const order = [...state.recordings].sort((a, b) => {
    return Number(a.status === 'done') - Number(b.status === 'done') || b.receivedAt - a.receivedAt
  })
  return <section className="iphone-inbox" aria-labelledby="iphone-inbox-heading" data-testid="iphone-inbox">
    <header>
      <h2 id="iphone-inbox-heading"><Smartphone size={17} />받은 녹음</h2>
      {state.folder && <button type="button" className="workspace-button" disabled={retrying}
        onClick={async () => {
          setRetrying(true)
          setError('')
          try { await window.yogurt.iphoneInbox.scan() }
          catch (e) { setError(errorMessage(e)) }
          finally { setRetrying(false) }
        }}><RefreshCw size={14} />지금 확인</button>}
    </header>
    {(state.message || state.pending > 0) && <p className="iphone-inbox-status" role="status">
      {state.message || '도착한 파일을 확인하고 있습니다.'}
    </p>}
    {error && <p className="import-error" role="alert">{error}</p>}
    {!order.length && !state.pending && <p className="iphone-inbox-status">음성 메모에서 공유 → Yogurt로 보내기를 누르세요.</p>}
    {order.slice(0, show).map(item => <IphoneInboxRow key={item.id} item={item} open={open} />)}
    {order.length > show && <button type="button" className="workspace-button" onClick={() => setShow(show + 8)}>녹음 더 보기</button>}
  </section>
}

function IphoneInboxRow({ item, open }: { item: IphoneRecording; open: (id: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const seconds = Math.round(item.durationMs / 1000)
  const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .filter((_, index) => index !== 0 || seconds >= 3600).map(n => String(n).padStart(2, '0')).join(':')
  const command = commands[item.status]
  return <article className="iphone-inbox-row" data-testid="iphone-recording" data-status={item.status}>
    <div className="iphone-inbox-copy">
      <strong>{item.title}</strong>
      <small>아이폰 · {duration} · {(item.bytes / 1_000_000).toLocaleString('ko-KR', { maximumFractionDigits: 2 })} MB · {new Date(item.receivedAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })}</small>
      <small>{statusLabels[item.status]}{item.message && ' · ' + item.message}</small>
    </div>
    <div className="iphone-inbox-actions">
      <button type="button" className="workspace-button" aria-expanded={playing} onClick={() => setPlaying(!playing)}>{playing ? '재생 닫기' : '원음 듣기'}</button>
      {item.meetingId && <button type="button" className="workspace-button" onClick={() => open(item.meetingId!)}>기록 열기</button>}
      {command && <button type="button" className="workspace-button primary" disabled={busy}
        onClick={async () => {
          setBusy(true)
          setError('')
          try { await window.yogurt.iphoneInbox.process(item.id) }
          catch (e) { setError(errorMessage(e)) }
          finally { setBusy(false) }
        }}>{command}</button>}
    </div>
    {playing && <audio controls preload="metadata" src={'yogurt-audio://' + item.id + '/them'} />}
    {error && <p className="import-error" role="alert">{error}</p>}
  </article>
}
