import { useEffect, useState } from 'react'
import { diagramOptions, type DiagramOptions } from '../../../shared/diagrams'
export function DiagramOptionsFields({ value, onChange }: { value?: DiagramOptions; onChange: (v: DiagramOptions) => void }) {
  const p = diagramOptions(value)
  return <fieldset className="diagram-options" data-testid="diagram-options"><legend>이해를 돕는 도표</legend><div className="organizer-form-grid">
    <label>도표 사용<select aria-label="도표 사용" value={p.mode} onChange={e => onChange({ ...p, mode: e.target.value as DiagramOptions['mode'] })}><option value="sections">주요 절마다 하나 · 기본</option><option value="auto">필요한 곳만</option><option value="off">사용 안 함</option></select></label>
    <label>도표 위치<select aria-label="도표 위치" value={p.placement} disabled={p.mode === 'off'} onChange={e => onChange({ ...p, placement: e.target.value as DiagramOptions['placement'] })}><option value="after">설명 글 아래</option><option value="before">설명 글 위</option></select></label>
  </div><p className="settings-description">본문의 주요 제목(##) 단위로 적용합니다. 개요·출처·확인 질문은 제외합니다. 원문에 있는 개념·관계로 도표를 만들며, 본문 설명도 함께 남깁니다.</p></fieldset>
}
export function DiagramSettings() {
  const [value, setValue] = useState<DiagramOptions>(), [message, setMessage] = useState('')
  useEffect(() => { void window.yogurt.settings.get().then(s => setValue(s.diagrams)).catch(e => setMessage(String(e))) }, [])
  const save = async (next: DiagramOptions) => { try { setValue(await window.yogurt.settings.setDiagrams(next)); setMessage('기본 설정을 저장했습니다.') } catch (e) { setMessage(String(e)) } }
  return <div className="settings-group diagram-settings"><h2>정리본의 도표 기본 설정</h2><p>회의·강의·Plaud·YouTube 정리에 공통으로 사용합니다. 각 기록의 정리 준비 창에서 별도로 바꿀 수 있습니다. 이미 저장한 글은 바뀌지 않습니다.</p>{value && <DiagramOptionsFields value={value} onChange={v => void save(v)} />}<p role="status">{message}</p></div>
}
