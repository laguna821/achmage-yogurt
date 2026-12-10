import type { Line } from './transcribe'

export type Span = { startMs: number; endMs: number }
export type AcousticAnalysis = { version: number; durationMs: number; speech: Span[]; speakers: (Span & { speaker: number })[] }
export type FilePart = Span & { acceptStartMs: number; acceptEndMs: number; speechMs: number }
export const FILE_PROFILE = 'acoustic-file-v1'

/** VAD owns speech detection once. Preserve padding; merge nearby utterances but
 * never concatenate away real time. Only forced cuts carry overlapping audio. */
export function planFile(a: AcousticAnalysis): FilePart[] {
  if (!Number.isFinite(a.durationMs) || a.durationMs <= 0) throw new Error('오디오 길이를 확인할 수 없습니다.')
  const speech = [...a.speech,...a.speakers].filter(s => Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs > s.startMs)
    .map(s => ({ startMs: Math.max(0, s.startMs - 300), endMs: Math.min(a.durationMs, s.endMs + 400) })).sort((x,y)=>x.startMs-y.startMs)
  // No detected speech is not proof of silence. Preserve a full-file fallback.
  if (!speech.length) speech.push({startMs:0,endMs:a.durationMs})
  const merged: Span[] = []
  for (const span of speech) {
    const prev = merged.at(-1)
    if(prev && (span.startMs<=prev.endMs || span.startMs-prev.endMs<=500&&span.endMs-prev.startMs<=27_000))prev.endMs=Math.max(prev.endMs,span.endMs)
    else merged.push({...span})
  }
  const out: FilePart[] = []
  for (const span of merged) {
    for (let at=span.startMs; at<span.endMs;) {
      const end=Math.min(span.endMs,at+27_000)
      const startMs=Math.max(0,at-300),endMs=Math.min(a.durationMs,end+300)
      out.push({startMs:Math.floor(startMs),endMs:Math.min(a.durationMs,Math.ceil(endMs)),acceptStartMs:at,acceptEndMs:end,
        speechMs:a.speech.reduce((n,s)=>n+Math.max(0,Math.min(end,s.endMs)-Math.max(at,s.startMs)),0)})
      at=end
    }
  }
  return out
}

/** Approximate token budget conservatively without introducing a second LLM tokenizer.
 * UTF-8 bytes upper-bound byte BPE token count; never split a unicode code point. */
export function boundedContext(text: string, budget = 120): string {
  let result=''
  for(const char of [...text].reverse()) { if(Buffer.byteLength(char+result)>budget)break;result=char+result }
  return result.trim()
}

export function concerns(lines: Line[], speechMs: number): string[] {
  const reasons=new Set<string>()
  if(!lines.length && speechMs>=300)reasons.add('speech-without-text')
  for(const l of lines) {
    if(l.quality?.review?.length)l.quality.review.forEach(r=>reasons.add(r))
    if(l.quality?.avgLogprob!==undefined && l.quality.avgLogprob < -1)reasons.add('uncertain-audio')
    const ts=l.text.split(/\s+/).filter(Boolean)
    if(ts.length>=8 && new Set(ts).size/ts.length<=0.25)reasons.add('repetition')
  }
  return [...reasons]
}

/** Token timestamps, when supplied, decide ownership at overlaps. Without valid
 * word times keep the entire segment at its midpoint; never invent word timing. */
export function ownedLines(lines: Line[], part: FilePart): Line[] {
  return lines.flatMap<Line>(l=>{
    const valid=l.words?.length && l.words.every(w=>Number.isFinite(w.startMs)&&Number.isFinite(w.endMs)&&w.endMs>=w.startMs&&w.startMs>=l.startMs-500&&w.endMs<=l.endMs+500)
    if(valid) {
      const words=l.words!.filter(w=>{const mid=(w.startMs+w.endMs)/2;return mid>=part.acceptStartMs&&mid<part.acceptEndMs})
      if(!words.length)return []
      // whisper.cpp returns text pieces with their original leading spaces.
      return [{...l,words,text:words.map(w=>w.text).join('').trim(),startMs:words[0].startMs,endMs:words.at(-1)!.endMs}]
    }
    const mid=(l.startMs+l.endMs)/2
    return mid>=part.acceptStartMs&&mid<part.acceptEndMs?[{...l,words:undefined}]:[]
  }).filter(l=>!!l.text.trim())
}

/** Assign only acoustically supported labels. A competing voice remains unknown.
 * Names are deliberately not inferred from subject matter or an attendee list. */
export function speakerAt(span: Span, speakers: AcousticAnalysis['speakers']): string|null {
  const scores=new Map<number,number>()
  for(const s of speakers){const overlap=Math.max(0,Math.min(span.endMs,s.endMs)-Math.max(span.startMs,s.startMs));if(overlap)scores.set(s.speaker,(scores.get(s.speaker)||0)+overlap)}
  const sorted=[...scores].sort((a,b)=>b[1]-a[1]),duration=Math.max(1,span.endMs-span.startMs)
  if(!sorted.length||sorted[0][1]/duration<0.5||sorted[1]&&sorted[1][1]>sorted[0][1]*0.35)return null
  return `화자 ${sorted[0][0]+1}`
}
export function attributeSpeakers(lines:Line[], speakers:AcousticAnalysis['speakers'], units:'pieces'|'words'='pieces'):(Line & {speaker:string|null})[]{
  return lines.flatMap(l=>{
    const candidates=speakers.filter(s=>s.startMs<l.endMs && s.endMs>l.startMs)
    const voices=new Set(candidates.map(s=>s.speaker))
    // Token time drift at pauses must not break one person's sentence into
    // alternating named/unknown syllables. Split only a real multi-voice span.
    if(!l.words?.length||voices.size<=1)return [{...l,speaker:speakerAt(l,candidates)}]
    // whisper.cpp emits tokenizer pieces, not linguistic words. Keep pieces
    // without a leading space together so a Korean word is never split by label.
    const lexical:NonNullable<Line['words']>=[]
    for(const w of l.words){const prev=lexical.at(-1);if(units==='pieces' && prev&&!/^\s/.test(w.text)){prev.text+=w.text;prev.endMs=Math.max(prev.endMs,w.endMs)}else lexical.push({...w})}
    const groups:(Line & {speaker:string|null})[]=[]
    for(const w of lexical){
      const speaker=speakerAt(w,candidates),prior=groups.at(-1)
      if(prior&&prior.speaker===speaker){prior.text+=w.text;prior.endMs=w.endMs;prior.words!.push(w)}
      else groups.push({...l,text:w.text,startMs:w.startMs,endMs:w.endMs,words:[w],speaker})
    }
    return groups.map(g=>({...g,text:g.text.trim()})).filter(g=>!!g.text)
  })
}
