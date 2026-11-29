import {afterEach,describe,it,expect,vi} from 'vitest'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {planFile,ownedLines,attributeSpeakers,boundedContext,concerns,type AcousticAnalysis} from '../src/main/asr/filePlan'
import {processAudioFile} from '../src/main/asr/fileProcessor'
import {createTranscriber,type Line} from '../src/main/asr/transcribe'
import {fileWhisperPrompt} from '../src/main/vocab'
import type {Segment} from '../src/main/store'

const roots:string[]=[]
afterEach(()=>roots.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})))
const line=(text='회의를 시작합니다',startMs=300,endMs=1000):Line=>({track:'them',text,startMs,endMs})
describe('acoustic boundaries and attribution',()=>{
 it('retains short quiet utterances and skips only gaps, including a speaker-detector-only utterance',()=>{
  const a:AcousticAnalysis={version:1,durationMs:60000,speech:[{startMs:100,endMs:200},{startMs:55000,endMs:56000}],speakers:[{startMs:30000,endMs:31000,speaker:0}]}
  const parts=planFile(a)
  expect(parts).toHaveLength(3)
  expect(parts[0].startMs).toBe(0)
  for(const s of [...a.speech,...a.speakers])expect(parts.some(p=>p.startMs<=s.startMs&&p.endMs>=s.endMs)).toBe(true)
  expect(parts.reduce((n,p)=>n+p.endMs-p.startMs,0)).toBeLessThan(6000)
 })
 it('bounds continuous speech and overlapping detector intervals without gaps',()=>{
  const parts=planFile({version:1,durationMs:138*60000,speech:[{startMs:0,endMs:138*60000}],speakers:[{startMs:400,endMs:10000,speaker:0}]})
  expect(parts[0].acceptStartMs).toBe(0);expect(parts.at(-1)!.acceptEndMs).toBe(138*60000)
  parts.forEach((p,i)=>{expect(p.endMs-p.startMs).toBeLessThanOrEqual(27600);if(i)expect(p.acceptStartMs).toBe(parts[i-1].acceptEndMs)})
 })
 it('falls back to the full file when VAD detects nothing',()=>{
  const parts=planFile({version:1,durationMs:37000,speech:[],speakers:[]})
  expect(parts[0].startMs).toBe(0);expect(parts.at(-1)!.endMs).toBe(37000)
 })
 it('retains genuine repeated words on opposite sides of a boundary exactly once',()=>{
  const lines=[{...line('네 네',26000,28000),words:[{text:'네',startMs:26000,endMs:26500},{text:' 네',startMs:27500,endMs:28000}]}]
  const left=ownedLines(lines,{startMs:0,endMs:27300,acceptStartMs:0,acceptEndMs:27000,speechMs:27000})
  const right=ownedLines(lines,{startMs:26700,endMs:30000,acceptStartMs:27000,acceptEndMs:30000,speechMs:3000})
  expect(left[0].text).toBe('네');expect(right[0].text).toBe('네')
 })
 it('splits by acoustic speaker changes and leaves overlap unknown',()=>{
  const lines=[{...line('안녕 반갑습니다',0,2000),words:[{text:'안녕',startMs:0,endMs:1000},{text:' 반갑습니다',startMs:1000,endMs:2000}]}]
  const speakers=[{startMs:0,endMs:1000,speaker:0},{startMs:1000,endMs:2000,speaker:1}]
  expect(attributeSpeakers(lines,speakers).map(x=>[x.text,x.speaker])).toEqual([['안녕','화자 1'],['반갑습니다','화자 2']])
  expect(attributeSpeakers(lines,[...speakers,{startMs:0,endMs:1000,speaker:2}])[0].speaker).toBeNull()
 })
 it('does not split a single-speaker sentence at token timing gaps or Korean syllables',()=>{
  const l={...line('말합니다 확인',0,2000),words:[{text:'말합',startMs:0,endMs:500},{text:'니다',startMs:500,endMs:900},{text:' 확인',startMs:1200,endMs:2000}]}
  expect(attributeSpeakers([l],[{startMs:0,endMs:750,speaker:0},{startMs:1300,endMs:2000,speaker:0}])).toMatchObject([{text:'말합니다 확인',speaker:'화자 1'}])
  const result=attributeSpeakers([l],[{startMs:0,endMs:500,speaker:0},{startMs:500,endMs:2000,speaker:1}])
  expect(result.map(x=>x.text).join(' ')).toBe('말합니다 확인')
  expect(result.some(x=>x.text==='니다')).toBe(false)
 })
 it('fits Korean glossary and context within a conservative token ceiling without cutting unicode',()=>{
  const glossary=fileWhisperPrompt({title:'무시',names:['김민수','박지은','홍길동'],companies:[],jargon:['한국어교육','실천이성비판']})
  const context=boundedContext('한국어로 발화한 문맥입니다. '.repeat(100))
  expect(glossary).toContain('김민수');expect(Buffer.byteLength(glossary+'\n'+context)).toBeLessThanOrEqual(221)
  expect(context).not.toContain('�')
 })
})

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'audio-pipeline-'));roots.push(root)
 const file=join(root,'original.wav'),model=join(root,'turbo.bin');writeFileSync(file,'unchanged original');writeFileSync(model,'same model')
 const segments:Segment[]=[],updateMeeting=vi.fn(),addSegments=vi.fn((ss:Omit<Segment,'id'>[])=>segments.push(...ss.map(s=>({...s,id:segments.length+1}))))
 const prepare=vi.fn(async(pcm:string)=>{writeFileSync(pcm,Buffer.alloc(32000*4));return {version:1,durationMs:2000,speech:[{startMs:100,endMs:1500}],speakers:[{startMs:0,endMs:2000,speaker:0}]}})
 const signal=new AbortController(),run=vi.fn(async()=>[line()])
 const p={root,id:'meeting',file,model,language:'ko',glossary:'',signal:signal.signal,progress:vi.fn(),prepare,
  store:{segments:()=>segments,addSegments,updateMeeting},send:vi.fn(),transcriber:()=>run}
 return {p,segments,signal,run,prepare}
}
function expandFixture(f:ReturnType<typeof fixture>){f.p.prepare.mockImplementationOnce(async pcm=>{writeFileSync(pcm,Buffer.alloc(64000*4));return {version:1,durationMs:4000,speech:[{startMs:100,endMs:1500}],speakers:[{startMs:0,endMs:1500,speaker:0}]}})}
describe('durable file transcription',()=>{
 it('does not repeat an identical full-file request with identical empty context',async()=>{
  const f=fixture();f.run.mockResolvedValue([{...line(),quality:{avgLogprob:-1.5,review:[]}}])
  const result=await processAudioFile(f.p)
  expect(f.run).toHaveBeenCalledTimes(1);expect(result.reviewCount).toBe(1)
 })
 it('replays a completed chunk after a DB failure without retranscribing or duplicating a user edit',async()=>{
  const f=fixture();f.p.store.addSegments.mockImplementationOnce(()=>{throw new Error('disk full')})
  await expect(processAudioFile(f.p)).rejects.toThrow('disk full')
  await processAudioFile(f.p)
  expect(f.run).toHaveBeenCalledTimes(1);expect(f.prepare).toHaveBeenCalledTimes(1);expect(f.segments).toHaveLength(1)
  f.segments[0].text='사용자가 직접 고친 문장'
  await processAudioFile(f.p)
  expect(f.segments).toHaveLength(1);expect(f.segments[0].text).toBe('사용자가 직접 고친 문장')
 })
 it('accepts a fractional-millisecond PCM tail without reading past EOF',async()=>{
  const f=fixture();f.p.prepare.mockImplementationOnce(async pcm=>{writeFileSync(pcm,Buffer.alloc(32001*4));return {version:1,durationMs:32001/16,speech:[{startMs:0,endMs:32001/16}],speakers:[]}})
  await processAudioFile(f.p);expect(f.run).toHaveBeenCalledWith(expect.objectContaining({samples:expect.any(Float32Array)}),expect.any(Object))
 })
 it('rejects incompatible resume settings while preserving prior results',async()=>{
  const f=fixture();await processAudioFile(f.p)
  await expect(processAudioFile({...f.p,language:'en'})).rejects.toThrow('설정이 바뀌었습니다')
  expect(f.segments).toHaveLength(1);expect(f.run).toHaveBeenCalledTimes(1)
 })
 it('does not commit after cancellation',async()=>{
  const f=fixture();f.run.mockImplementationOnce(async()=>{f.signal.abort();return [line()]})
  await expect(processAudioFile(f.p)).rejects.toThrow()
  expect(f.segments).toHaveLength(0);expect(f.p.store.updateMeeting).not.toHaveBeenCalled()
 })
 it('keeps conflicting numbers as alternatives instead of choosing by fluency',async()=>{
  const f=fixture();expandFixture(f);f.run.mockResolvedValueOnce([{...line('4천만원'),quality:{avgLogprob:-1.5,review:[]}}]).mockResolvedValueOnce([line('8천만원')])
  await processAudioFile(f.p)
  expect(f.run).toHaveBeenCalledTimes(2);expect(f.segments[0].text).toBe('4천만원')
  const part=JSON.parse(readFileSync(join(f.p.root,'meetings/meeting/audio-pipeline/parts/000000.json'),'utf8'))
  expect(part.review).toContain('alternative-reading');expect(part.contextAfter).toBe('')
 })
 it('recovers previously empty speech and flags the recovered span',async()=>{
  const f=fixture();expandFixture(f);f.run.mockResolvedValueOnce([]).mockResolvedValueOnce([line('작은 목소리')])
  const result=await processAudioFile(f.p)
  expect(f.segments[0].text).toBe('작은 목소리');expect(result.reviewCount).toBe(1)
 })
})

it('file ASR saves evidence, disables duplicate VAD and retains uncertain real names',async()=>{
 const forms:FormData[]=[],evidence:unknown[]=[]
 const transcribe=createTranscriber({url:async()=> 'http://local',language:()=> 'ko',prompt:()=> '김민수 박지은',onEvidence:e=>evidence.push(e),
  fetchFn:async(_url,opts)=>{forms.push(opts!.body as FormData);return new Response(JSON.stringify({segments:[{text:'김민수 박지은',start:0,end:1,avg_logprob:-1.5,no_speech_prob:0.7}]}))}})
 const lines=await transcribe({track:'them',startMs:0,samples:new Float32Array(16000)},{file:true,context:'앞선 발언'})
 expect(lines[0].text).toBe('김민수 박지은');expect(concerns(lines,1000)).toContain('uncertain-audio')
 expect(forms[0].get('vad')).toBe('false');expect(forms[0].get('prompt')).toContain('앞선 발언');expect(evidence).toHaveLength(1)
})
