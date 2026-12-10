import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, it, vi} from 'vitest'
import {changeLegacySpeakers} from '../src/main/asr/legacySpeakers'
import {openStore} from '../src/main/store'

const clean:Array<()=>void>=[]
afterEach(()=>{for(const drop of clean.splice(0).reverse())drop()})
it('relabels a legacy Whisper transcript using word times, preserves edits and reclusters again after PCM removal',async()=>{
  const root=mkdtempSync(join(tmpdir(),'yogurt-legacy-'));clean.push(()=>rmSync(root,{recursive:true,force:true}))
  const store=openStore(join(root,'store.db'));clean.push(()=>store.close())
  const {id}=store.createMeeting({title:'demo',startedAt:1,endedAt:6001,eventId:null,app:null,state:'done',attendees:[]})
  const dir=join(root,'meetings',id,'audio-pipeline'), parts=join(dir,'parts')
  mkdirSync(parts,{recursive:true})
  const save=(path:string,obj:unknown)=>writeFileSync(path,JSON.stringify(obj))
  save(join(dir,'result.json'),{profile:'acoustic-file-v1',complete:true,durationMs:6000})
  const speech=[{startMs:0,endMs:6000}], initial={version:1,speech,durationMs:6000,speakers:[{...speech[0],speaker:0}]}
  save(join(dir,'analysis.json'),initial)
  save(join(dir,'review.json'),{exists:true,complete:true,items:[],total:0})
  const pcm=join(dir,'audio.f32');writeFileSync(pcm,Buffer.alloc(6000*64))
  const common={track:'them' as const,meetingId:id,speaker:'화자 1'}
  store.addSegments([{...common,startMs:0,endMs:2000,text:'두 사람'},{...common,startMs:2100,endMs:3000,text:'직접 고친 문장'},
    {...common,startMs:3100,endMs:4000,text:'이름을 확인함',speaker:'김 선생님'}])
  store.setNotes(id,{enhanced:'직접 쓴 회의록',edited:true})
  save(join(parts,'000000.json'),{version:1,lines:[{track:'them',words:[{text:'두',startMs:0,endMs:1000},{text:' 사람',startMs:1000,endMs:2000},{text:' 틀린문장',startMs:2100,endMs:3000}]}]})
  const changed={...initial,speakers:[{startMs:0,endMs:1000,speaker:0},{startMs:1000,endMs:6000,speaker:1}]}
  const analyze=vi.fn(async (input:string,_out:string,_count:number|undefined,_s:AbortSignal,features?:string,baseline?:string)=>{
    expect(input).toBe(pcm);expect(baseline).toBe(join(dir,'analysis.json'));writeFileSync(features!,'vectors');return changed
  })
  const recluster=vi.fn(async()=>initial)
  const deps={root,store,refresh:vi.fn(),analyze,recluster}
  await changeLegacySpeakers(id,2,new AbortController().signal,deps)
  expect(store.segments(id).map(s=>[s.text,s.speaker])).toEqual([['두','화자 1'],['사람','화자 2'],['직접 고친 문장','화자 2'],['이름을 확인함','김 선생님']])
  expect(store.notes(id).enhanced).toBe('직접 쓴 회의록')
  expect(JSON.parse(readFileSync(join(dir,'review.json'),'utf8')).speakerCount).toBe(2)
  const previous=join(dir,'legacy-speakers','previous.json')
  expect(existsSync(previous)).toBe(true);expect(JSON.parse(readFileSync(previous,'utf8'))[0].text).toBe('두 사람')
  rmSync(pcm)
  await changeLegacySpeakers(id,1,new AbortController().signal,deps)
  expect(analyze).toHaveBeenCalledTimes(1);expect(recluster).toHaveBeenCalledTimes(1)
  expect(store.segments(id).at(-1)?.speaker).toBe('김 선생님')
})
