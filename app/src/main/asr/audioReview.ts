import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {AudioReview} from '../../shared/audioReview'
import type {Evidence} from '../../shared/organizer'

export function readAudioReview(root:string,id:string):AudioReview {
  if(!/^[a-f0-9-]{36}$/.test(id))return {exists:false,items:[],total:0,complete:false}
  const dir=join(root,'meetings',id,'audio-pipeline')
  try{
    const review=JSON.parse(readFileSync(join(dir,'review.json'),'utf8')) as AudioReview
    return {exists:true,items:review.items.slice(0,50),total:review.total,complete:existsSync(join(dir,'result.json'))}
  }catch{return {exists:false,items:[],total:0,complete:false}}
}
export function audioReviewEvidence(root:string,id:string):Evidence|undefined{
  const review=readAudioReview(root,id)
  if(!review.exists)return
  return {id:'AUDIO1',provider:'transcript',title:'원음 기반 화자 구분과 인식 불확실성',locator:'이 기록의 로컬 audio-pipeline 검토 기록',issueIds:[],
    text:JSON.stringify({notice:'화자 N은 이 녹음의 음향 군집이며 실명이 아니다. 아래는 미확정 ASR 후보이다. 매끄러운 문맥만으로 숫자·이름·부정 표현을 확정하거나 화자를 바꾸지 않는다. 원음 불확실성이 남은 중요 내용은 확인 필요로 남긴다. 교정 근거와 수정 전후를 기록한다.',total:review.total,items:review.items.slice(0,20)})}
}
