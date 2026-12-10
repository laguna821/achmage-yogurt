import { useEffect, useState } from 'react'
import type { FileSpeechSettings } from '../../../shared/audioReview'
import { SpokenSetting } from './SpokenSetting'
import { Jargon } from './Jargon'

export function SpeechSettings() {
  const [settings, setSettings] = useState<FileSpeechSettings>()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let open = true
    void window.yogurt.speech.get().then(s => {
      if (open) { setSettings(s); setChoice(s.selected) }
    }).catch(e => { if (open) setMessage(String(e)) })
    return () => { open = false }
  }, [])
  async function apply(update: () => Promise<string>) {
    setBusy(true)
    setMessage('')
    try {
      setMessage(await update())
      const saved = await window.yogurt.speech.get()
      setSettings(saved)
      setChoice(saved.selected)
    } catch (e) { setMessage(String(e)) }
    finally { setBusy(false) }
  }
  return <section>
    <h2 className="settings-section-heading">로컬 음성 전사</h2>
    <div className="settings-group">
      <div className="settings-row">
        <div className="settings-row-copy">
          <label className="settings-label" htmlFor="file-engine">녹음·파일의 최종 전사</label>
          <p className="settings-description">Nano는 처음 원음을 전사할 때 약 505MB를 내려받습니다. 이후 오프라인에서도 사용할 수 있습니다. YouTube 자막이나 Plaud 전사문이 있으면 바로 정리합니다.</p>
        </div>
        <select id="file-engine" className="settings-select" value={settings?.fileEngine ?? 'nano'} disabled={!settings || busy}
          onChange={e => { const engine = e.target.value as FileSpeechSettings['fileEngine']; void apply(async () => {
            await window.yogurt.speech.selectFile(engine)
            return '다음 원음 전사에 적용합니다.'
          }) }}>
          <option value="nano">Cohere Transcribe 2 Nano</option>
          <option value="whisper">Whisper · 아래 선택한 모델</option>
        </select>
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <label className="settings-label" htmlFor="speech-model">녹음 중 실시간 미리보기</label>
          <p className="settings-description">녹음하는 동안에도 전사문을 보려면 Whisper 모델을 준비하세요. 녹음이 끝나면 위에서 선택한 엔진이 최종 전사를 맡습니다.</p>
        </div>
        <select id="speech-model" className="settings-select" disabled={!settings || busy} value={choice} onChange={e => setChoice(e.target.value)}>
          {settings?.models.map(m => <option key={m.id} value={m.id}>{m.name} · {(m.bytes / 1e6).toFixed(0)}MB</option>)}
        </select>
        <button className="workspace-button" disabled={busy || !choice || (choice === settings?.selected && settings.previewReady)}
          onClick={() => void apply(async () => (await window.yogurt.speech.select(choice)).message)}>
          {busy ? '적용 중…' : settings?.previewReady && choice === settings.selected ? '준비됨' : '모델 다운로드·적용'}
        </button>
      </div>
      {message && <div className="settings-row"><p role="status">{message}</p></div>}
      <SpokenSetting/>
    </div>
    <Jargon/>
  </section>
}
