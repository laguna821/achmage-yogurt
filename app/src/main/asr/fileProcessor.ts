import type { AudioReviewItem } from '../../shared/audioReview'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Segment, Store } from '../store'
import { command, decodeArgs, mediaTool, type AudioRange } from '../imports/tools'
import { attributeSpeakers, boundedContext, concerns, FILE_PROFILE, ownedLines, planFile, type AcousticAnalysis } from './filePlan'
import type { Line, Transcribe } from './transcribe'

type Saved = Omit<Segment,'id'>
export type FileRequest = {
  id:string; file:string; range?:AudioRange; signal:AbortSignal; progress:(message:string)=>void
  rerunId?:string; rerunBaseline?:Segment[]; direct?:boolean; sourceTracks?:Partial<Record<'me'|'them',string>>; speakerCount?:number
}
type Evidence = { startMs:number; endMs:number; response:unknown; filtered:{text:string;reason:string}[] }
type ChunkRecord = { version:1; index:number; lines:Line[]; attributed:Saved[]; review:string[]; attempts:Evidence[]; contextAfter:string; retried:boolean; retryMs?:number }
export function atomicJson(path:string,value:unknown){writeFileSync(path+'.tmp',JSON.stringify(value),{mode:0o600});renameSync(path+'.tmp',path)}
const digest=(data:string)=>createHash('sha256').update(data).digest('hex')
export async function hashFile(file:string, signal?:AbortSignal){
  const hash=createHash('sha256')
  for await(const block of createReadStream(file,{signal}))hash.update(block)
  return hash.digest('hex')
}
function readJson<T>(path:string):T|undefined{try{return JSON.parse(readFileSync(path,'utf8'))}catch{return}}
export function audioRuntime(){
  const roots=[process.resourcesPath,join(__dirname,'../../resources'),join(__dirname,'../../../resources'),join(process.cwd(),'resources')].filter((s):s is string=>!!s)
  for(const root of roots){const python=join(root,'python',process.platform==='win32'?'python.exe':'bin/python3'),script=join(root,'audio/analyze.py');if(existsSync(python)&&existsSync(script)&&existsSync(join(root,'audio/manifest.json')))return {root,python,script}}
  throw new Error('음성 분석 도구가 설치본에 없습니다. 최신 Achmage Yogurt 설치본으로 업데이트하세요. 원음은 보존됩니다.')
}

/** Idempotent projection of a cached chunk into the existing store. A user edit at
 * the same acoustic span wins; cache replay cannot overwrite it. */
export function newSegments(lines:Saved[],existing:Segment[]):Saved[]{
  const key=(s:Saved)=>`${s.track}:${s.startMs}:${s.endMs}`
  const seen=new Set(existing.map(key))
  return lines.filter(s=>{const k=key(s);if(seen.has(k))return false;seen.add(k);return true})
}

export async function processAudioFile(p:FileRequest & {
  root:string; model:string; language?:string; glossary:string
  store:Pick<Store,'segments'|'addSegments'|'updateMeeting'>
  send:(s:Saved)=>void
  transcriber:(evidence:(e:Evidence)=>void)=>Transcribe
  /** Tests exercise the entire checkpoint/control flow without launching models. */
  prepare?:(pcm:string,out:string)=>Promise<AcousticAnalysis>
}){
  const check=()=>p.signal.throwIfAborted()
  check()
  const dir=join(p.root,'meetings',p.id,'audio-pipeline'),partsDir=join(dir,'parts')
  mkdirSync(partsDir,{recursive:true,mode:0o700})
  const runtime=p.prepare?undefined:audioRuntime()
  const model=statSync(p.model)
  const identity={profile:FILE_PROFILE,source:await hashFile(p.file),range:p.range??{},language:p.language??'auto',
    model:{name:basename(p.model),size:model.size,modified:model.mtimeMs},glossary:p.glossary,
    analysis:runtime?digest(readFileSync(join(runtime.root,'audio/manifest.json'),'utf8')):'test'}
  check()
  const key=digest(JSON.stringify(identity)),manifestPath=join(dir,'manifest.json')
  const prior=readJson<{key:string}>(manifestPath)
  if(prior&&prior.key!==key)throw new Error('이 작업의 음성·모델·언어 설정이 바뀌었습니다. 이전 전사는 보존했습니다. 바뀐 설정은 새 기록으로 가져와 적용하세요.')
  if(!prior)atomicJson(manifestPath,{version:1,key,identity,createdAt:Date.now()})
  const pcm=join(dir,'audio.f32'),analysisPath=join(dir,'analysis.json')
  let analysis=readJson<AcousticAnalysis>(analysisPath)
  if(!analysis){
    p.progress('음성의 발화 구간과 화자를 확인하고 있습니다. 원음은 이 컴퓨터에서 처리됩니다.')
    if(p.prepare)analysis=await p.prepare(pcm,analysisPath)
    else {
      if(!existsSync(pcm)){
        const args=decodeArgs(p.file,p.range);args[args.length-1]=pcm+'.part';args.splice(1,0,'-y')
        await command(mediaTool('ffmpeg'),args,p.signal);chmodSync(pcm+'.part',0o600);renameSync(pcm+'.part',pcm)
      }
      let pending=''
      await command(runtime!.python,[runtime!.script,'--pcm',pcm,'--out',analysisPath],p.signal,b=>{
        pending+=b;let at:number
        while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at);pending=pending.slice(at+1);try{const d=JSON.parse(line);if(d.stage==='vad'||d.stage==='speakers')p.progress(`${d.stage==='vad'?'발화 구간':'목소리별 화자'} 확인 중 · ${d.percent}%`)}catch{/* stderr is diagnostic, not progress */}}
        if(pending.length>8000)pending=''
      })
      analysis=readJson<AcousticAnalysis>(analysisPath)
    }
    check();if(!analysis)throw new Error('음성 분석 결과를 읽지 못했습니다. 다시 시작하면 원음을 재사용합니다.')
    atomicJson(analysisPath,analysis)
  }
  const plan=planFile(analysis),pcmHandle=await open(pcm,'r')
  const sampleCount=(await pcmHandle.stat()).size/4
  if(!Number.isInteger(sampleCount)||Math.abs(sampleCount-analysis.durationMs*16)>1){await pcmHandle.close();throw new Error('준비된 오디오 길이가 분석 결과와 다릅니다. 원본과 완료된 전사는 보존했습니다.')}
  const readSamples=async(startMs:number,endMs:number)=>{
    const start=Math.floor(startMs*16),count=Math.min(sampleCount,Math.ceil(endMs*16))-start,b=Buffer.alloc(count*4)
    const {bytesRead}=await pcmHandle.read(b,0,b.length,start*4)
    if(bytesRead!==b.length)throw new Error('준비된 오디오가 불완전합니다. 원본 파일을 확인하세요.')
    return new Float32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))
  }
  let evidence:Evidence[]=[],context='',previousEnd=-Infinity,retriedMs=0,reviewCount=0,reused=0
  const transcribe=p.transcriber(e=>evidence.push(e))
  const reviews:AudioReviewItem[]=[]
  const started=Date.now()
  try{
    for(const [index,part] of plan.entries()){
      check()
      p.progress(`전사·화자 정리 중 · ${index+1}/${plan.length} 구간${reused?` · ${reused}개 이어서 사용`:''}`)
      const path=join(partsDir,String(index).padStart(6,'0')+'.json')
      let record=readJson<ChunkRecord>(path)
      if(record?.version!==1||record.index!==index)record=undefined
      if(record){reused++;if(record.retried)retriedMs+=record.retryMs??part.endMs-part.startMs}
      else {
        if(part.startMs-previousEnd>3000)context=''
        evidence=[]
        const chunk={track:'them' as const,startMs:part.startMs,samples:await readSamples(part.startMs,part.endMs)}
        let lines=ownedLines(await transcribe(chunk,{file:true,context,signal:p.signal}),part)
        let review=concerns(lines,part.speechMs),retried=false,retryMs=0
        const startMs=Math.max(0,part.startMs-600),endMs=Math.min(analysis.durationMs,part.endMs+600)
        const changedInput=!!context||startMs!==part.startMs||endMs!==part.endMs
        // Limit additional ASR to 15% of the file (one short chunk minimum).
        // Retry changes context/boundaries, not model/beam; never a second full pass.
        if(review.length&&changedInput&&retriedMs+endMs-startMs<=Math.max(30_000,analysis.durationMs*0.15)){
          check();retried=true;retryMs=endMs-startMs;retriedMs+=retryMs
          p.progress(`불확실한 음성을 다시 확인하고 있습니다 · ${index+1}/${plan.length} 구간`)
          const candidate=ownedLines(await transcribe({track:'them',startMs,samples:await readSamples(startMs,endMs)},{file:true,context:'',signal:p.signal}),part)
          const candidateReview=concerns(candidate,part.speechMs)
          // Only recover missing speech automatically. Conflicting words/numbers
          // are not settled by fluency or a higher, uncalibrated log probability.
          if(!lines.length&&candidate.length){lines=candidate;review=[...candidateReview,'recovered-speech']}
          else if(lines.map(l=>l.text).join(' ')!==candidate.map(l=>l.text).join(' '))review=[...new Set([...review,'alternative-reading'])]
        }
        const contextAfter=review.length?'':boundedContext(lines.map(l=>l.text).join(' '))
        const attributed=attributeSpeakers(lines,analysis.speakers).map(l=>({meetingId:p.id,track:l.track,startMs:l.startMs,endMs:l.endMs,text:l.text,speaker:l.speaker??'화자 미확인'}))
        if(attributed.some(l=>l.speaker==='화자 미확인'))review=[...new Set([...review,'speaker-unresolved'])]
        record={version:1,index,lines,attributed,review,attempts:evidence,contextAfter,retried,retryMs}
        check();atomicJson(path,record) // write-ahead: replay fills a missing DB commit.
      }
      check()
      const additions=newSegments(record.attributed,p.store.segments(p.id))
      if(additions.length){p.store.addSegments(additions);additions.forEach(p.send)}
      reviewCount+=record.review.length?1:0;context=record.contextAfter;previousEnd=part.endMs
      if(record.review.length){
        const last=record.attempts.at(-1)?.response as {segments?:{text:string}[]}|undefined
        const text=record.lines.map(l=>l.text).join(' '),alternative=last?.segments?.map(s=>s.text).join(' ').trim()
        reviews.push({index,startMs:part.acceptStartMs,endMs:part.acceptEndMs,text:text.slice(0,2000),alternative:alternative!==text?alternative?.slice(0,2000):undefined,reasons:record.review})
      }
      atomicJson(join(dir,'review.json'),{exists:true,items:reviews,total:reviews.length,complete:false})
      atomicJson(join(dir,'progress.json'),{completed:index+1,total:plan.length,reviewCount,reused,at:Date.now()})
    }
    check()
    atomicJson(join(dir,'result.json'),{complete:true,profile:FILE_PROFILE,durationMs:analysis.durationMs,chunks:plan.length,reviewCount,reused,retriedMs,elapsedMs:Date.now()-started})
    p.store.updateMeeting(p.id,{transcriptionPending:false})
    return {reviewCount,durationMs:analysis.durationMs}
  }finally{await pcmHandle.close()}
}
