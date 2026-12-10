import {existsSync,readFileSync,statSync} from 'node:fs'
import {join} from 'node:path'
import type {AudioReview} from '../../shared/audioReview'
import type {Evidence} from '../../shared/organizer'

function fromJson<T>(path:string):T|undefined {
  try { return JSON.parse(readFileSync(path,'utf8')) as T } catch { return undefined }
}
function runDir(dir:string, marker:'current'|'pending') {
  const key=fromJson<{run:string}>(join(dir,'nano',marker+'.json'))?.run
  if(typeof key==='string' && /^[a-f0-9]{64}$/.test(key))return join(dir,'nano',key)
}
function versionFile(dir:string, version:'previous'|'alternative') {
  const locations=[runDir(dir,'pending'),runDir(dir,'current'),join(dir,'legacy-speakers')]
  for(const sub of locations) {
    if(!sub)continue
    const file=join(sub,version+'.json')
    if(existsSync(file) && statSync(file).size>2)return file
  }
}
export function readAudioVersion(root:string,id:string,version:unknown):string {
  if(!/^[a-f0-9-]{36}$/.test(id)||!(version==='previous'||version==='alternative'))throw new Error('전사 버전을 확인하세요.')
  const file=versionFile(join(root,'meetings',id,'audio-pipeline'),version)
  if(!file)return ''
  const rows=fromJson<{speaker:string|null;text:string}[]>(file)
  return (rows??[]).map(row=>row.speaker?row.speaker+' · '+row.text:row.text).join('\n')
}
export function readAudioReview(root:string,id:string):AudioReview {
  const empty={exists:false,items:[],total:0,complete:false}
  if(!/^[a-f0-9-]{36}$/.test(id))return empty
  const dir=join(root,'meetings',id,'audio-pipeline')
  const current=runDir(dir,'current'),pending=runDir(dir,'pending')
  const legacy=fromJson<{profile?:string;complete:boolean}>(join(dir,'result.json'))?.profile==='acoustic-file-v1'
  const nano=current ?? (legacy ? undefined : pending)
  const final=nano?fromJson<{speakerCount?:number|null}>(join(nano,'final.json')):undefined
  const combined=fromJson<AudioReview & {run?:string}>(join(dir,'review.json'))
  const review=nano ? (combined?.run && nano.endsWith(combined.run) ? combined : fromJson<AudioReview>(join(nano,'review.json'))) : combined
  if(!review && !nano && !pending)return empty
  return {exists:true,items:review?.items.slice(0,50)??[],total:review?.total??0,
    complete:nano?!!final:legacy,engine:nano?'nano':'whisper',speakerCount:final?.speakerCount??review?.speakerCount,
    speakersAvailable:nano?!!final:legacy&&(existsSync(join(dir,'audio.f32'))||existsSync(join(dir,'legacy-speakers','speaker-features-v1.npz'))),
    previous:!!versionFile(dir,'previous'),alternative:!!versionFile(dir,'alternative')}
}
export function audioReviewEvidence(root:string,id:string):Evidence|undefined{
  const review=readAudioReview(root,id)
  if(!review.exists)return
  return {id:'AUDIO1',provider:'transcript',title:'원음 기반 화자 구분과 인식 불확실성',locator:'이 기록의 로컬 audio-pipeline 검토 기록',issueIds:[],
    text:JSON.stringify({notice:'화자 N은 이 녹음의 음향 군집이며 실명이 아니다. 아래는 미확정 ASR 후보이다. 매끄러운 문맥만으로 숫자·이름·부정 표현을 확정하거나 화자를 바꾸지 않는다. 원음 불확실성이 남은 중요 내용은 확인 필요로 남긴다. 교정 근거와 수정 전후를 기록한다.',total:review.total,items:review.items.slice(0,20)})}
}
