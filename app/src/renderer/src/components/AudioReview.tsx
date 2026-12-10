import { useEffect, useState } from 'react'
import type { AudioReview as Review, RecordingFinalState } from '../../../shared/audioReview'
import { clock } from '../../../shared/transcript'

type Props = { id: string; play: (ms: number) => void; playable: boolean }

export function AudioReview(props: Props) { return <ReviewPanel key={props.id} {...props}/> }

function ReviewPanel({id, play, playable}: Props) {
  const [review, setReview] = useState<Review>()
  const [job, setJob] = useState<RecordingFinalState | null>(null)
  const [count, setCount] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [version, setVersion] = useState<{ kind: string; text: string }>()
  useEffect(() => {
    let active = true, seq = 0
    const load = async () => {
      const ticket = ++seq
      try {
        const [r,j] = await Promise.all([window.yogurt.imports.audioReview(id), window.yogurt.nano.final(id)])
        if (active && ticket === seq) { setReview(r); setJob(j) }
      } catch (e) { if (active && ticket === seq) setMessage(String(e)) }
    }
    void load()
    const offJobs = window.yogurt.imports.onChange(jobs => {
      if (jobs.some(j => j.meetingId === id)) void load()
    })
    const offFinal = window.yogurt.nano.onFinal(m => { if (m === id) void load() })
    const offText = window.yogurt.transcript.onSpeakers(m => { if (m === id) void load() })
    return () => { active = false; offJobs(); offFinal(); offText() }
  }, [id])

  if (!review?.exists && !job) return null
  const draft = count ?? String(job?.speakerCount ?? review?.speakerCount ?? '')
  const value = draft.trim() === '' ? null : Number(draft)
  const valid = value === null || (Number.isInteger(value) && value >= 1 && value <= 32)
  async function act(run: () => Promise<void>) {
    setBusy(true); setMessage('')
    try { await run() } catch (e) { setMessage(String(e)) } finally { setBusy(false) }
  }
  function showVersion(kind: 'previous' | 'alternative') {
    if (version?.kind === kind) { setVersion(undefined); return }
    void act(async () => setVersion({kind, text: await window.yogurt.nano.version(id, kind)}))
  }
  const nano = review?.engine === 'nano' || !!job
  return <div className="mx-4 my-2 rounded-lg border border-line px-3 py-2 text-sm" data-testid="audio-review">
    <p className="font-medium">{nano ? 'Cohere Transcribe 2 Nano' : 'Whisper'}{nano && !review?.complete && ' · 최종 전사 준비 중'}</p>
    {job && <p role="status" className="my-1">{job.message} {job.state === 'failed' &&
      <button className="bar-btn" disabled={busy} onClick={() => void act(() => window.yogurt.nano.retry(id))}>최종 전사 다시 시도</button>}</p>}
    {review?.complete && <p className="text-muted">‘화자 1’ 등의 표시는 목소리를 기준으로 구분한 결과입니다.</p>}
    {(job?.state === 'pending' || job?.state === 'failed' || review?.speakersAvailable) && <div className="my-2 flex flex-wrap items-center gap-2">
      <label>화자 수 <input type="number" min="1" max="32" step="1" className="w-16 rounded border border-line px-1"
        value={draft} placeholder="자동" disabled={busy || job?.state === 'running'} onChange={e => setCount(e.target.value)}/></label>
      <button className="bar-btn" disabled={busy || !valid || job?.state === 'running'} onClick={() => void act(async () => {
        if (job) await window.yogurt.nano.pendingSpeakers(id, value)
        else setReview(await window.yogurt.nano.speakers(id, value))
        setCount(undefined)
        setMessage(job ? '화자 수를 저장했습니다.' : '저장한 전사문에 화자 구분을 적용했습니다.')
      })}>{busy ? '처리 중…' : job ? '화자 수 적용' : '화자만 다시 구분'}</button>
    </div>}
    {(review?.previous || review?.alternative) && <div className="my-2">
      {review.previous && <button className="bar-btn" disabled={busy} onClick={() => showVersion('previous')}>이전 녹취록 보기</button>}
      {review.alternative && <button className="bar-btn" disabled={busy} onClick={() => showVersion('alternative')}>새 전사 후보 보기</button>}
      {version && <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap">{version.text}</pre>}
    </div>}
    {message && <p role="status">{message}</p>}
    {review && review.total > 0 && <details className="mt-2"><summary className="cursor-pointer">원음 확인이 필요한 {review.total}개 구간</summary>
      <p className="my-2 text-muted">인식 후보가 다르거나 불확실한 부분입니다. 정리할 때도 미확정 정보로 전달합니다.</p>
      <ul className="max-h-64 overflow-auto">{review.items.map(r => <li key={r.index} className="border-t border-line py-2">
        <button className="bar-btn mr-2" disabled={!playable} onClick={() => play(r.startMs)}>{clock(r.startMs)} 원음 듣기</button>
        <span>{r.text || '인식된 문장이 없습니다.'}</span>
        {r.alternative && <p className="mt-1 text-muted">다른 인식 후보 {r.alternative}</p>}
      </li>)}</ul>{review.total > review.items.length && <p>처음 {review.items.length}개 구간을 표시합니다.</p>}
    </details>}
  </div>
}
