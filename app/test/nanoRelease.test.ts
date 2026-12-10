import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore, type Store } from '../src/main/store'
import { fileEngineOf } from '../src/main/asr/fileEngine'
import { processNanoFile, changeNanoSpeakers } from '../src/main/asr/nanoFile'
import type { Transcribe } from '../src/main/asr/transcribe'
import { readAudioReview } from '../src/main/asr/audioReview'
import { whoSaid } from '../src/shared/exportNotes'
import { transcriptText } from '../src/main/notes/enhance'

const fixtures: {root:string; store:Store}[] = []
afterEach(() => { for (const f of fixtures.splice(0)) { f.store.close(); rmSync(f.root,{recursive:true,force:true}) } })
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'yogurt-nano-'))
  const store = openStore(join(root,'store.db'))
  fixtures.push({root,store})
  const {id} = store.createMeeting({title:'테스트',state:'stopped',startedAt:1,endedAt:1001,eventId:null,app:null,attendees:[]})
  const file = join(root,'source'); writeFileSync(file,'a sample')
  const call = vi.fn<Transcribe>(async c=>[{track:c.track,startMs:0,endMs:1000,text:'반갑습니다',
    words:[{text:'반갑습니다',startMs:0,endMs:1000}]}])
  const deps = {
    root, store, refresh:vi.fn(), modelKey:'nano-test', language:'ko',
    decode:async (_file:string,pcm:string)=>{writeFileSync(pcm,Buffer.alloc(16_000*4))},
    withSession:async (use:(t:Transcribe)=>Promise<void>)=>{await use(call)},
    analyze:vi.fn(async (_pcm:string,_out:string,count?:number)=>{
      expect(store.segments(id).some(s=>s.text==='반갑습니다')).toBe(true)
      return {version:1,durationMs:1000,speech:[{startMs:0,endMs:1000}],speakers:[{startMs:0,endMs:1000,speaker:count===2?1:0}]}
    })
  }
  return {call,id,root,store,deps,request:{id,file,signal:new AbortController().signal,progress:vi.fn()}}
}
it('uses Nano for a fresh installation and respects explicit legacy and new model selection',()=>{
  expect(fileEngineOf({})).toBe('nano')
  expect(fileEngineOf({asrModel:'whisper-small'})).toBe('whisper')
  expect(fileEngineOf({fileAsrEngine:'nano',asrModel:'whisper-small'})).toBe('nano')
})
it('preserves distinct room voices in exported Markdown and notes prompts',()=>{
  const f=setup()
  f.store.addSegments([{meetingId:f.id,track:'me',speaker:'화자 2',startMs:0,endMs:100,text:'안녕하세요'}])
  const rows=f.store.segments(f.id)
  expect(whoSaid(rows[0])).toBe('화자 2')
  expect(transcriptText(rows)).toBe('화자 2: 안녕하세요')
})
it('publishes text before speaker analysis and reassigns speakers without invoking ASR again',async()=>{
  const f=setup()
  await processNanoFile(f.request,f.deps)
  expect(f.store.segments(f.id)).toMatchObject([{text:'반갑습니다',speaker:'화자 1'}])
  await changeNanoSpeakers(f.id,2,new AbortController().signal,f.deps)
  expect(f.store.segments(f.id)).toMatchObject([{text:'반갑습니다',speaker:'화자 2'}])
  expect(f.call).toHaveBeenCalledTimes(1)
  const result=JSON.parse(readFileSync(join(f.root,'meetings',f.id,'audio-pipeline','result.json'),'utf8'))
  expect(result).toMatchObject({complete:true,engine:'nano',speakerCount:2})
})
it('keeps an existing transcript current when an explicit new version fails speaker analysis',async()=>{
  const f=setup()
  await processNanoFile(f.request,f.deps)
  const current=f.store.segments(f.id)
  f.call.mockImplementationOnce(async c=>[{track:c.track,startMs:0,endMs:1000,text:'새 후보',words:[{text:'새 후보',startMs:0,endMs:1000}]}])
  const failing={...f.deps,analyze:async()=>{throw new Error('analysis interrupted')}}
  await expect(processNanoFile({...f.request,rerunId:'rerun-test'},failing)).rejects.toThrow('analysis interrupted')
  expect(f.store.segments(f.id)).toEqual(current)
  expect(readAudioReview(f.root,f.id)).toMatchObject({complete:true,engine:'nano'})
})
it('reassigns every finalized recording interval after append without repeating ASR',async()=>{
  const f=setup()
  const first={...f.request,direct:true,sourceTracks:{me:f.request.file}}
  await processNanoFile(first,f.deps)
  await processNanoFile({...first,range:{start:1}},f.deps)
  await changeNanoSpeakers(f.id,2,new AbortController().signal,f.deps)
  expect(f.store.segments(f.id).map(s=>[s.startMs,s.speaker])).toEqual([[0,'화자 2'],[1000,'화자 2']])
  expect(f.call).toHaveBeenCalledTimes(2)
})
it('keeps both recording intervals intact when a late speaker pass fails',async()=>{
  const f=setup(),first={...f.request,direct:true,sourceTracks:{me:f.request.file}}
  await processNanoFile(first,f.deps)
  await processNanoFile({...first,range:{start:1}},f.deps)
  const old=f.store.segments(f.id)
  const analyze=f.deps.analyze.getMockImplementation()!
  let calls=0
  const secondFails={...f.deps,analyze:async (a:string,b:string,n?:number)=>{
    if(++calls===2)throw new Error('speaker pass unavailable')
    return analyze(a,b,n)
  }}
  await expect(changeNanoSpeakers(f.id,2,new AbortController().signal,secondFails)).rejects.toThrow('speaker pass unavailable')
  expect(f.store.segments(f.id)).toEqual(old)
})
it('preserves an edited note and earlier transcript on resumed direct recordings',async()=>{
  const f=setup()
  f.store.addSegments([{meetingId:f.id,track:'me',speaker:'me',startMs:0,endMs:650,text:'앞서 기록한 말'}])
  f.store.setNotes(f.id,{enhanced:'직접 고친 회의록',edited:true})
  await processNanoFile({...f.request,direct:true,sourceTracks:{me:f.request.file},range:{start:1}},f.deps)
  expect(f.store.segments(f.id).map(s=>[s.text,s.startMs])).toEqual([['앞서 기록한 말',0],['반갑습니다',1000]])
  expect(f.store.notes(f.id)).toMatchObject({enhanced:'직접 고친 회의록',edited:true})
})
