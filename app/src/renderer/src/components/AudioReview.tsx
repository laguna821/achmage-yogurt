import {useEffect,useState} from 'react'
import type {AudioReview as Review} from '../../../shared/audioReview'
import {clock} from '../../../shared/transcript'

export function AudioReview({id,play,playable}:{id:string;play:(ms:number)=>void;playable:boolean}){
 const [review,setReview]=useState<Review>()
 useEffect(()=>{let alive=true;const load=()=>{void window.yogurt.imports.audioReview(id).then(r=>{if(alive)setReview(r)}).catch(()=>{})};load();const off=window.yogurt.imports.onChange(jobs=>{if(jobs.some(j=>j.meetingId===id&&['done','failed','interrupted','cancelled'].includes(j.stage)))load()});return()=>{alive=false;off()}},[id])
 if(!review?.exists)return null
 return <div className="mx-4 my-2 rounded-lg border border-line px-3 py-2 text-sm" data-testid="audio-review">
  <p className="text-muted">원음을 분석한 전사입니다. ‘화자 1’ 등의 표시는 목소리에 따른 구분이며, 실제 이름은 아직 확인되지 않았습니다.</p>
  {review.total>0&&<details className="mt-2"><summary className="cursor-pointer">원음 확인이 필요한 {review.total}개 구간</summary>
   <p className="my-2 text-muted">인식 후보가 다르거나 불확실한 부분입니다. 원문을 보존했으며, 정리할 때도 미확정 정보로 전달합니다.</p>
   <ul className="max-h-64 overflow-auto">{review.items.map(r=><li key={r.index} className="border-t border-line py-2">
    <button className="bar-btn mr-2" disabled={!playable} onClick={()=>play(r.startMs)}>{clock(r.startMs)} 원음 듣기</button>
    <span>{r.text||'인식된 문장이 없습니다.'}</span>
    {r.alternative&&<p className="mt-1 text-muted">다른 인식 후보: {r.alternative}</p>}
   </li>)}</ul>{review.total>review.items.length&&<p>처음 {review.items.length}개 구간을 표시합니다.</p>}
  </details>}
 </div>
}
