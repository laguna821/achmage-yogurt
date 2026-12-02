import type { PendingDiagram } from '../../../shared/diagrams'

export function DiagramRepairNotice({ sections, working, disabled, onRetry }: {
  sections: PendingDiagram[]; working: boolean; disabled: boolean; onRetry: () => void
}) {
  return <div className="organizer-actions" data-testid="diagram-repair">
    <details>
      <summary>도표 보완 필요 · {sections.length}개 절</summary>
      <ul>{sections.map(s => <li key={s.id}>{s.title}</li>)}</ul>
    </details>
    <button type="button" className="workspace-button" data-testid="diagram-retry" disabled={disabled || working} onClick={onRetry}>
      {working ? '도표 보완 중…' : '도표만 다시 시도'}
    </button>
  </div>
}
