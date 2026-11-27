import { PlaudConnectionSettings } from './PlaudWorkspace'
import { useEffect, useState } from 'react'
import { GmailConnectionSettings } from './GmailConnectionSettings'

export function SourceConnectionSettings() {
  const [vault,setVault] = useState('')
  useEffect(()=>{void window.yogurt.organizer.vault.get().then(setVault)},[])
  return <section data-testid="source-connection-settings">
    <h2 className="settings-section-heading">자료 연결</h2>
    <PlaudConnectionSettings/>
    <GmailConnectionSettings/>
    <div className="skin-controls"><span>볼트 폴더: {vault || '선택하지 않음 · 기존 Achmage 연결 사용'}</span><button onClick={()=>void window.yogurt.organizer.vault.choose().then(setVault)}>볼트 폴더 선택</button>{vault && <button onClick={()=>void window.yogurt.organizer.vault.clear().then(setVault)}>폴더 연결 해제</button>}</div>
    <div className="settings-group"><div className="settings-row"><div className="settings-row-copy"><p className="settings-label">Obsidian·Achmage 볼트 / 공개 웹</p><p className="settings-description">이 컴퓨터의 Achmage 및 웹 검색 연결을 사용합니다. 기록마다 준비 창에서 탐색 범위를 고를 수 있고, 실제 사용한 출처와 연결 실패는 근거 대장에 남습니다.</p></div></div></div>
  </section>
}
