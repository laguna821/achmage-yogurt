export type DiagramOptions = { mode: 'sections' | 'auto' | 'off'; placement: 'before' | 'after' }
export type PendingDiagram = { id: string; title: string }
export type DiagramRepair = { sections: PendingDiagram[]; options: DiagramOptions; documentHash: string }
export const defaultDiagramOptions: DiagramOptions = { mode: 'sections', placement: 'after' }
export function diagramOptions(raw?: Partial<DiagramOptions> | null): DiagramOptions {
  return { mode: raw?.mode === 'auto' || raw?.mode === 'off' ? raw.mode : 'sections', placement: raw?.placement === 'before' ? 'before' : 'after' }
}
export function diagramInstruction(raw?: Partial<DiagramOptions>): string {
  const p = diagramOptions(raw)
  if (p.mode === 'off') return 'DIAGRAM POLICY: No Mermaid diagrams. Keep all substantive facts in prose/tables.'
  return `DIAGRAM POLICY: ${p.mode === 'sections' ? 'Exactly ONE useful Mermaid diagram for EACH substantive main ## section (each video topic). Exclude overview, references and unresolved-question appendices.' : 'Use Mermaid only where it makes source-supported structure clearer; do not force one into every section.'}
Place diagrams consistently ${p.placement === 'before' ? 'immediately below the section heading, BEFORE its explanatory prose' : 'AFTER all explanatory prose in that section'}. Never replace prose with diagrams.
Use only facts already explained in that section. Preserve uncertainty, negation, proposals versus decisions. Do not invent causal arrows, steps, actors or values just to draw a diagram. For non-sequential ideas use a grouped concept map with labelled associations, not a fake workflow. Prefer 3–8 short nodes, readable on a laptop. Use flowchart LR/TB, mindmap, sequenceDiagram or stateDiagram-v2. ASCII node IDs, quoted short labels, at most four horizontal steps. Add %% @caption and %% @alt comments. No init, links, click, HTML, classDef or style directives. The app supplies brand colors.`
}
