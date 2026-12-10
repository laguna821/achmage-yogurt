import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, statSync} from 'node:fs'
import {chmod, open, rename, rm} from 'node:fs/promises'
import {join} from 'node:path'
import type {Segment, Store} from '../store'
import {command, decodeArgs, mediaTool, type AudioRange} from '../imports/tools'
import {atomicJson, hashFile, type FileRequest} from './fileProcessor'
import { changeLegacySpeakers } from './legacySpeakers'
import {attributeSpeakers, concerns, ownedLines} from './filePlan'
import type {Line, Transcribe} from './transcribe'
import type {AudioReviewItem} from '../../shared/audioReview'
import {fileSpeakerAnalysis, type SpeakerServices} from './speakerCache'

type Track = 'me'|'them'
type Row = Omit<Segment,'id'>
type TrackFile = {track:Track;file:string;sha256:string}
type Run = {
  run:string; profile:string; language?:string; modelKey:string; runtimeVersion?:string
  direct:boolean; rerunId?:string; offsetMs:number; range?:AudioRange; tracks:TrackFile[]
}
type Services = SpeakerServices & {
  root:string; store:Pick<Store,'updateMeeting'|'meeting'|'segments'|'replaceTranscriptRange'>
  refresh:(id:string)=>void; modelKey:string; runtimeVersion?:string; language?:string
  withSession:(use:(transcribe:Transcribe)=>Promise<void>)=>Promise<void>
  decode?:(file:string,pcm:string,range:AudioRange|undefined,signal:AbortSignal)=>Promise<void>
}
const profile='nano-verbatim-word-v1'
const sampleRate=16_000
const windowMs=120_000
const overlapMs=800
const active=new Set<string>()
const read=<T>(file:string):T=>JSON.parse(readFileSync(file,'utf8')) as T
const pipeDir=(root:string,id:string)=>join(root,'meetings',id,'audio-pipeline')
const sortRows=(a:Row,b:Row)=>a.startMs-b.startMs || a.endMs-b.endMs || a.track.localeCompare(b.track)
const content=(rows:Row[])=>[...rows].sort(sortRows).map(r=>[r.track,r.startMs,r.endMs,r.text,r.speaker,!!r.hidden,!!r.echoConfident])
const same=(a:Row[],b:Row[])=>JSON.stringify(content(a))===JSON.stringify(content(b))
export function validSpeakerCount(count:unknown):count is number|undefined {
  return count===undefined || (typeof count==='number' && Number.isInteger(count) && count>=1 && count<=32)
}
async function decode(file:string,pcm:string,range:AudioRange|undefined,signal:AbortSignal){
  const args=decodeArgs(file,range)
  args.splice(1,0,'-y')
  args[args.length-1]=pcm+'.part'
  await command(mediaTool('ffmpeg'),args,signal)
  await chmod(pcm+'.part',0o600)
  await rename(pcm+'.part',pcm)
}
function ensureCurrent(id:string,svc:Services,signal:AbortSignal){
  signal.throwIfAborted()
  const m=svc.store.meeting(id)
  if(!m || m.trashedAt!=null || m.state==='recording')throw new Error('기록이 녹음 중이거나 휴지통으로 이동해 전사를 중단했습니다.')
}
async function withRecord<T>(id:string,work:()=>Promise<T>){
  if(active.has(id))throw new Error('이 기록의 전사가 진행 중입니다.')
  active.add(id)
  try{return await work()}finally{active.delete(id)}
}
type Projection = {run:Run;dir:string;rows:Row[];beforeMs:number}

function publish(id:string,svc:Services,parts:Projection[],signal:AbortSignal) {
  ensureCurrent(id,svc,signal)
  const all=svc.store.segments(id,{hidden:true})
  const projected:Row[]=[]
  for(const {run,dir,rows,beforeMs} of parts) {
    const inRange=(row:Row)=>row.startMs>=run.offsetMs && row.startMs<beforeMs
    const current=all.filter(inRange), next=rows.filter(inRange)
    const last=join(dir,'projection.json'),intent=join(dir,'projection-intent.json')
    const previous=read<Row[]>(existsSync(last)?last:join(dir,'previous.json')).filter(inRange)
    const interrupted=existsSync(intent)?read<Row[]>(intent).filter(inRange):undefined
    if(!same(current,next) && !same(current,previous) && !(interrupted && same(current,interrupted))){
      atomicJson(join(dir,'alternative.json'),next)
      throw new Error('녹취록이 편집되어 현재 내용을 보존했습니다. 새 전사 후보는 기록에 별도 보관했습니다.')
    }
    projected.push(...next)
  }
  const from=parts[0].run.offsetMs, before=parts[parts.length-1].beforeMs
  const current=all.filter(r=>r.startMs>=from && r.startMs<before)
  if(!same(current,projected)){
    // One transaction covers all appended intervals. A crash can leave either side of this intent on disk.
    for(const part of parts)atomicJson(join(part.dir,'projection-intent.json'),part.rows)
    if(!svc.store.replaceTranscriptRange(id,from,current,projected,before))throw new Error('녹취록이 바뀌어 현재 내용을 보존했습니다.')
  }
  for(const part of parts)atomicJson(join(part.dir,'projection.json'),part.rows)
  svc.refresh(id)
}
async function recognize(track:Track,dir:string,svc:Services,signal:AbortSignal,
    progress:(s:string)=>void,getPcm:()=>Promise<string>):Promise<Line[]> {
  const done=join(dir,'words.json')
  if(existsSync(done))return read<Line[]>(done)
  const pcm=await getPcm(), bytes=statSync(pcm).size
  if(!bytes||bytes%4)throw new Error('준비된 음성 샘플이 불완전합니다.')
  const durationMs=bytes*1000/(sampleRate*4), all:Line[]=[]
  const total=Math.ceil(durationMs/windowMs)
  const handle=await open(pcm,'r')
  try {
    // A partial recognition resumes at its first uncommitted window.
    await svc.withSession(async transcribe=>{
      for(let index=0; index<total; index++){
        signal.throwIfAborted()
        const saved=join(dir,String(index).padStart(6,'0')+'.json')
        if(existsSync(saved)){all.push(...read<Line[]>(saved));continue}
        progress('Cohere Nano 전사 중 · '+(index+1)+'/'+total)
        const start=index*windowMs,end=Math.min(durationMs,start+windowMs)
        const left=Math.max(0,start-overlapMs),right=Math.min(durationMs,end+overlapMs)
        const at=Math.round(left*16)*4,n=Math.round(right*16)*4-at
        const buffer=Buffer.alloc(n)
        let consumed=0
        while(consumed<n){
          const got=await handle.read(buffer,consumed,n-consumed,at+consumed)
          if(!got.bytesRead)throw new Error('음성을 끝까지 읽을 수 없습니다.')
          consumed+=got.bytesRead
        }
        const part={startMs:left,endMs:right,acceptStartMs:start,acceptEndMs:end,speechMs:end-start}
        const samples=new Float32Array(buffer.buffer,buffer.byteOffset,n/4)
        const lines=ownedLines(await transcribe({track,startMs:left,samples},{file:true,signal}),part)
        signal.throwIfAborted()
        atomicJson(saved,lines)
        all.push(...lines)
      }
    })
  } finally {await handle.close()}
  atomicJson(done,all)
  return all
}
function shift(row:Line,offset:number):Line {
  return {...row,startMs:Math.round(row.startMs+offset),endMs:Math.round(row.endMs+offset),
    words:row.words?.map(w=>({...w,startMs:w.startMs+offset,endMs:w.endMs+offset}))}
}
function segment(id:string,line:Line,speaker:string|null):Row{
  return {meetingId:id,track:line.track,startMs:line.startMs,endMs:line.endMs,text:line.text,speaker}
}
async function render(id:string,run:Run,svc:Services,signal:AbortSignal,count:number|undefined,
    progress:(s:string)=>void,reassign:boolean,beforeMs=Number.MAX_SAFE_INTEGER){
  const base=pipeDir(svc.root,id), dir=join(base,'nano',run.run)
  const pcms=run.tracks.map(t=>join(dir,t.track,'audio.f32'))
  const byTrack=new Map<Track,Line[]>()
  const getPcm=async(i:number)=>{
    if(!existsSync(pcms[i])){
      const source=run.tracks[i]
      if(!existsSync(source.file))throw new Error('이 이전 전사에는 재분류할 목소리 특징이 없고 보관한 원음도 없습니다. 원음을 다시 가져와 화자 수를 지정하세요.')
      if(reassign && await hashFile(source.file,signal)!==source.sha256)throw new Error('보관한 원음이 변경되어 화자 분석을 중단했습니다.')
      await (svc.decode??decode)(source.file,pcms[i],run.range,signal)
    }
    return pcms[i]
  }
  try {
    for(const [i,t] of run.tracks.entries()){
      const sub=join(dir,t.track)
      mkdirSync(sub,{recursive:true,mode:0o700})
      if(reassign && !existsSync(join(sub,'words.json')))throw new Error('이 전사의 단어 시각이 없어 화자를 다시 구분할 수 없습니다.')
      byTrack.set(t.track,await recognize(t.track,sub,svc,signal,progress,()=>getPcm(i)))
    }
    const raw=[...byTrack.values()].flat()
    if(!raw.length)throw new Error('음성은 저장됐지만 인식된 발화가 없습니다.')
    const initial=raw.map(l=>segment(id,shift(l,run.offsetMs),l.track==='me'?'me':null)).sort(sortRows)
    if(!reassign && !run.rerunId && !existsSync(join(dir,'final.json')))publish(id,svc,[{run,dir,rows:initial,beforeMs}],signal)
    progress(run.rerunId?'새 전사 버전의 화자를 확인하고 있습니다.':'전사문을 열 수 있습니다. 화자를 확인하고 있습니다.')
    const final:Row[]=[], issues:AudioReviewItem[]=[]
    const hasSystemSpeech=!!byTrack.get('them')?.length
    const previous=read<Segment[]>(join(dir,'previous.json')).filter(s=>s.hidden || !!s.speaker && s.speaker!=='me' && !/^화자 (\d+|미확인)$/.test(s.speaker))
    for(const [i,t] of run.tracks.entries()){
      const lines=byTrack.get(t.track)!
      if(!lines.length)continue
      const micOfCall=t.track==='me' && hasSystemSpeech
      const analysis=micOfCall?undefined:await fileSpeakerAnalysis(join(dir,t.track),()=>getPcm(i),count,signal,svc)
      const labeled=analysis?attributeSpeakers(lines,analysis.speakers,'words'):lines.map(l=>({...l,speaker:'me'}))
      for(const line of labeled){
        const timed=shift(line,run.offsetMs)
        const row=segment(id,timed,line.speaker??'화자 미확인')
        if(run.direct){
          const match=previous.filter(s=>s.track===row.track && Math.min(s.endMs,row.endMs)-Math.max(s.startMs,row.startMs)>(row.endMs-row.startMs)/2)
          const names=new Set(match.map(s=>s.speaker).filter((v):v is string=>!!v && v!=='me' && !/^화자 (\d+|미확인)$/.test(v)))
          if(names.size===1)row.speaker=[...names][0]
          if(match.some(s=>s.hidden)){row.hidden=true;row.echoConfident=match.some(s=>s.echoConfident)}
        }
        final.push(row)
        const reasons=concerns([line],line.endMs-line.startMs)
        if(row.speaker==='화자 미확인')reasons.push('speaker-unresolved')
        if(reasons.length)issues.push({index:issues.length,startMs:row.startMs,endMs:row.endMs,text:line.text,reasons})
      }
    }
    final.sort(sortRows)
    ensureCurrent(id,svc,signal)
    const result={complete:true,engine:'nano',modelSha256:run.modelKey,runtimeVersion:run.runtimeVersion,
      run:run.run,profile:run.profile,speakerCount:count??null,words:raw.reduce((n,l)=>n+(l.words?.length??0),0)}
    const review={exists:true,complete:true,total:issues.length,items:issues.slice(0,50)}
    return {projection:{run,dir,rows:final,beforeMs},review,result}
  } finally {
    // PCM is a derived copy of private audio; only source recordings follow the retention preference.
    for(const pcm of pcms){await rm(pcm,{force:true});await rm(pcm+'.part',{force:true})}
  }
}
async function commitFinals(id:string,svc:Services,signal:AbortSignal,items:Awaited<ReturnType<typeof render>>[],append:boolean) {
  const base=pipeDir(svc.root,id),marker=join(base,'nano','current.json')
  const prior=existsSync(marker)?read<{run:string;runs?:string[]}>(marker):undefined
  const first=items[0].projection.run
  const keep=append && first.direct && first.offsetMs>0 && prior ? (prior.runs??[prior.run]).filter(key=>
    /^[a-f0-9]{64}$/.test(key) && read<Run>(join(base,'nano',key,'run.json')).offsetMs<first.offsetMs) : []
  publish(id,svc,items.map(i=>i.projection),signal)
  for(const {projection,review,result} of items) {
    atomicJson(join(projection.dir,'review.json'),review)
    atomicJson(join(projection.dir,'final.json'),result)
  }
  const runs=[...keep,...items.map(i=>i.result.run)]
  const last=items[items.length-1].result
  const reviews=runs.map(key=>read<{total:number;items:AudioReviewItem[]}>(join(base,'nano',key,'review.json')))
  const combined=reviews.flatMap(r=>r.items).slice(0,50).map((row,index)=>({...row,index}))
  atomicJson(join(base,'review.json'),{exists:true,complete:true,run:last.run,total:reviews.reduce((n,r)=>n+r.total,0),items:combined})
  atomicJson(join(base,'result.json'),last)
  atomicJson(marker,{run:last.run,runs})
  const pending=join(base,'nano','pending.json')
  if(existsSync(pending) && read<{run:string}>(pending).run===last.run)await rm(pending,{force:true})
  svc.store.updateMeeting(id,{transcriptionPending:false})
  svc.refresh(id)
}
export async function processNanoFile(request:FileRequest,svc:Services):Promise<void>{
  if(!validSpeakerCount(request.speakerCount))throw new Error('화자 수는 1~32명 범위로 지정하세요.')
  return withRecord(request.id,async()=>{
    const {id,signal}=request,base=pipeDir(svc.root,id)
    ensureCurrent(id,svc,signal)
    const tracks:TrackFile[]=[]
    for(const [track,file] of Object.entries(request.sourceTracks??{them:request.file})){
      if(file)tracks.push({track:track as Track,file,sha256:await hashFile(file,signal)})
    }
    const offsetMs=request.direct?Math.round((request.range?.start??0)*1000):0
    const identity={profile,modelKey:svc.modelKey,runtimeVersion:svc.runtimeVersion,
      language:svc.language,direct:!!request.direct,rerunId:request.rerunId,offsetMs,range:request.range,tracks:tracks.map(t=>[t.track,t.sha256])}
    const key=createHash('sha256').update(JSON.stringify(identity)).digest('hex')
    const run:Run={...identity,run:key,tracks},dir=join(base,'nano',key)
    mkdirSync(dir,{recursive:true,mode:0o700})
    const prior=join(dir,'previous.json')
    if(!existsSync(prior))atomicJson(prior,(request.rerunBaseline??svc.store.segments(id,{hidden:true})).filter(r=>r.startMs>=offsetMs))
    atomicJson(join(dir,'run.json'),run)
    atomicJson(join(base,'nano','pending.json'),{run:key})
    const final=join(dir,'final.json')
    const count=request.speakerCount??(existsSync(final)?read<{speakerCount?:number|null}>(final).speakerCount??undefined:undefined)
    const next=await render(id,run,svc,signal,count,request.progress,false)
    await commitFinals(id,svc,signal,[next],true)
  })
}
export async function changeNanoSpeakers(id:string,count:number|undefined,signal:AbortSignal,svc:Services){
  if(!validSpeakerCount(count))throw new Error('화자 수는 1~32명 범위로 지정하세요.')
  return withRecord(id,async()=>{
    ensureCurrent(id,svc,signal)
    const base=pipeDir(svc.root,id),marker=join(base,'nano','current.json')
    if(!existsSync(marker))return changeLegacySpeakers(id,count,signal,svc)
    const {run:key,runs}=read<{run:string;runs?:string[]}>(marker)
    const saved=(runs??[key]).map(k=>{
      if(!/^[a-f0-9]{64}$/.test(k))throw new Error('저장된 전사 버전을 확인하세요.')
      const dir=join(base,'nano',k)
      if(!existsSync(join(dir,'final.json')))throw new Error('원음 전사가 끝난 후 화자 수를 변경하세요.')
      return read<Run>(join(dir,'run.json'))
    })
    const prepared=[]
    for(const [i,run] of saved.entries())prepared.push(await render(id,run,svc,signal,count,()=>{},true,saved[i+1]?.offsetMs))
    await commitFinals(id,svc,signal,prepared,false)
  })
}
