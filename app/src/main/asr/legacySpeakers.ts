import {existsSync, mkdirSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import type {Segment, Store} from '../store'
import type {AudioReview} from '../../shared/audioReview'
import {atomicJson} from './fileProcessor'
import {attributeSpeakers, speakerAt} from './filePlan'
import {fileSpeakerAnalysis, type SpeakerServices} from './speakerCache'
import type {Line} from './transcribe'

type Services=SpeakerServices & {
  root:string; store:Pick<Store,'meeting'|'segments'|'replaceTranscriptRange'>; refresh:(id:string)=>void
}
type Words=NonNullable<Line['words']>
const json=<T>(path:string):T=>JSON.parse(readFileSync(path,'utf8')) as T

function savedWords(parts:string):Record<'me'|'them',Words> {
  const words:Record<'me'|'them',Words>={me:[],them:[]}
  if(!existsSync(parts))return words
  for(const name of readdirSync(parts).sort()){
    if(!/^\d+\.json$/.test(name))continue
    for(const line of json<{lines:Line[]}>(join(parts,name)).lines){
      for(const word of line.words??[])words[line.track].push(word)
    }
  }
  for(const track of ['me','them'] as const)words[track].sort((a,b)=>a.startMs-b.startMs)
  return words
}

function wordsOf(row:Segment,words:Words):Words {
  let low=0,high=words.length
  while(low<high){
    const middle=Math.floor((low+high)/2)
    if(words[middle].startMs<row.startMs)low=middle+1
    else high=middle
  }
  const matched:Words=[]
  for(let i=low;i<words.length && words[i].startMs<row.endMs;i++){
    if(words[i].endMs<=row.endMs)matched.push(words[i])
  }
  return matched
}

export async function changeLegacySpeakers(id:string,count:number|undefined,signal:AbortSignal,svc:Services):Promise<void>{
  if(count!==undefined&&(!Number.isInteger(count)||count<1||count>32))throw new Error('화자 수는 1~32명 범위로 지정하세요.')
  const check=()=>{
    signal.throwIfAborted()
    const meeting=svc.store.meeting(id)
    if(!meeting||meeting.trashedAt!=null||meeting.state==='recording')throw new Error('화자 구분을 적용할 수 없는 기록입니다.')
  }
  check()
  const base=join(svc.root,'meetings',id,'audio-pipeline'),root=join(base,'legacy-speakers')
  const resultPath=join(base,'result.json')
  const result=existsSync(resultPath)?json<{profile?:string;complete?:boolean}>(resultPath):undefined
  if(result?.profile!=='acoustic-file-v1'||!result.complete)throw new Error('완료된 기존 Whisper 파일 전사를 찾을 수 없습니다.')
  mkdirSync(root,{recursive:true,mode:0o700})
  const baseline=join(base,'analysis.json')
  const analysis=await fileSpeakerAnalysis(root,async()=>{
    const pcm=join(base,'audio.f32')
    if(!existsSync(pcm))throw new Error('이 이전 기록에는 목소리 특징과 분석용 원음이 없습니다. 원음을 다시 가져오세요.')
    return pcm
  },count,signal,svc,existsSync(baseline)?baseline:undefined)
  check()
  // Use the latest DB text after acoustic analysis. A named speaker or a hand edit must survive a new count.
  const current=svc.store.segments(id,{hidden:true}), words=savedWords(join(base,'parts'))
  const previous=join(root,'previous.json')
  if(!existsSync(previous))atomicJson(previous,current)
  const updated=current.flatMap<Omit<Segment,'id'>>(row=>{
    if(row.speaker && !/^화자 (\d+|미확인)$/.test(row.speaker))return [row]
    const timed=wordsOf(row,words[row.track])
    if(timed.length && timed.map(w=>w.text).join('').trim()===row.text){
      return attributeSpeakers([{...row,words:timed}],analysis.speakers).map(line=>({
        ...row,startMs:line.startMs,endMs:line.endMs,text:line.text,speaker:line.speaker??'화자 미확인',
      }))
    }
    return [{...row,speaker:speakerAt(row,analysis.speakers)??'화자 미확인'}]
  })
  if(updated.length!==current.length || updated.some((row,i)=>row.speaker!==current[i].speaker || row.text!==current[i].text)){
    if(!svc.store.replaceTranscriptRange(id,0,current,updated))throw new Error('편집된 녹취록을 보존했습니다. 화자 구분을 다시 시도하세요.')
  }
  const reviewPath=join(base,'review.json')
  const review=existsSync(reviewPath)?json<AudioReview>(reviewPath):{exists:true,complete:true,items:[],total:0}
  atomicJson(reviewPath,{...review,speakerCount:count??null})
  svc.refresh(id)
}
