import { onMeetingStart, onMeetingStopSaved } from '../meeting'
import type { RecordingFinals } from './recordingFinal'

/** Register before live preview, which may clear the meeting's pending state when it stops. */
export function hookRecordingFinalLifecycle(jobs: () => RecordingFinals, enabled: (id: string) => boolean,
    drained: (id: string) => Promise<unknown>): () => void {
  const offStart = onMeetingStart(m => {
    const finals = jobs()
    finals.interrupt()
    if (enabled(m.id)) finals.start(m.id, m.resume?.startMs)
  })
  const offStop = onMeetingStopSaved(m => {
    const finals = jobs()
    if (finals.pending(m.id)) void drained(m.id).then(() => finals.tick()).catch(e => console.error('최종 녹음 전사 대기열을 확인하지 못했습니다.', e))
  })
  return () => { offStart(); offStop() }
}
