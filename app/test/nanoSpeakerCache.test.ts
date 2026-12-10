import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { changeNanoSpeakers, processNanoFile } from '../src/main/asr/nanoFile'
import { openStore } from '../src/main/store'

const clean: Array<() => void> = []
afterEach(() => { for (const dispose of clean.splice(0).reverse()) dispose() })
function folder() { const path = mkdtempSync(join(tmpdir(), 'yogurt-voices-')); clean.push(() => rmSync(path,{recursive:true,force:true})); return path }
const analysis = {version:1,durationMs:1000,speech:[{startMs:0,endMs:1000}],speakers:[{startMs:0,endMs:1000,speaker:0}]}
it('relabels a finished recording after retention removes the source, without decoding or transcribing again', async () => {
  const root=folder(), store=openStore(join(root,'store.db')); clean.push(()=>store.close())
  const {id}=store.createMeeting({title:'meeting',state:'stopped',startedAt:2,endedAt:1002,eventId:null,app:null,attendees:[]})
  const file=join(root,'me.ogg'); writeFileSync(file,'original')
  const decode=vi.fn(async (_file:string,out:string)=>{writeFileSync(out,Buffer.alloc(64_000))})
  const call=vi.fn(async ()=>[{track:'me' as const,startMs:0,endMs:1000,text:'두 사람',words:[{text:'두',startMs:20,endMs:120},{text:' 사람',startMs:200,endMs:900}]}])
  const first=vi.fn(async (_pcm:string,_out:string,_count: number|undefined,_signal:AbortSignal,cache?:string)=>{
    if(cache)writeFileSync(cache,'fixture vectors')
    return analysis
  })
  const recluster=vi.fn(async (cache:string,_out:string,count:number|undefined)=>{
    expect(readFileSync(cache,'utf8')).toBe('fixture vectors')
    expect(count).toBe(2)
    return {...analysis,speakers:[{startMs:0,endMs:130,speaker:0},{startMs:150,endMs:1000,speaker:1}]}
  })
  const service={root,store,modelKey:'sample',refresh:()=>{},decode,analyze:first,recluster,
    withSession:async (use:(transcribe:typeof call)=>Promise<void>)=>use(call)}
  const signal=new AbortController().signal
  await processNanoFile({id,direct:true,file,sourceTracks:{me:file},progress:()=>{},signal},service)
  rmSync(file)
  await changeNanoSpeakers(id,2,signal,service)
  expect(store.segments(id).map(s=>[s.speaker,s.text])).toEqual([['화자 1','두'],['화자 2','사람']])
  expect(first).toHaveBeenCalledTimes(1)
  expect(recluster).toHaveBeenCalledTimes(1)
  expect(call).toHaveBeenCalledTimes(1)
  expect(decode).toHaveBeenCalledTimes(1)
})

const python=join(process.cwd(),'resources','python',process.platform==='win32'?'python.exe':'bin/python3')
it.skipIf(!existsSync(python))('clusters stored WeSpeaker vectors with no PCM, VAD or recognition',()=>{
  const dir=folder(), cache=join(dir,'voices.npz'), out=join(dir,'speakers.json')
  const sample=[
    'import numpy as np,sys',
    'np.savez(sys.argv[1],version=1,duration=1200.,speech=np.array([[0,1200]]),bounds=np.array([[0,400],[400,800],[800,1200]]),vectors=np.array([[1,0],[0,1],[.99,.01]],dtype=np.float32),original=np.array([[0,1200,0]]),original_count=-1)',
  ].join('\n')
  execFileSync(python,['-c',sample,cache])
  execFileSync(python,[join(process.cwd(),'resources/audio/analyze.py'),'--features',cache,'--out',out,'--speakers','2'])
  const result=JSON.parse(readFileSync(out,'utf8'))
  expect(result.speakers.map((r:{speaker:number})=>r.speaker)).toEqual([0,1,0])
  expect(result.speech).toEqual([{startMs:0,endMs:1200}])
})

it.skipIf(!existsSync(python))('keeps overlapping voices out of extracted vectors and restores original auto turns from the cache',()=>{
  const dir=folder(), file=join(dir,'features.npz')
  const verify=[
    'import sys,numpy as np',
    'sys.path.insert(0,sys.argv[1])',
    'import speaker_cache as c',
    'class Stream:',
    ' def accept_waveform(self,rate,data): self.samples=data',
    ' def input_finished(self): pass',
    'class Extractor:',
    ' dim=2',
    ' def create_stream(self): return Stream()',
    ' def is_ready(self,s): return len(s.samples)>0',
    ' def compute(self,s): return [1.,0.] if s.samples.mean()>0 else [0.,1.]',
    'c.sherpa.SpeakerEmbeddingExtractor=lambda config:Extractor()',
    'turns=[dict(startMs=0,endMs=1100,speaker=2),dict(startMs=900,endMs=2000,speaker=5)]',
    "base=dict(version=1,durationMs=2000,speech=[dict(startMs=0,endMs=2000)],speakers=turns)",
    'pcm=np.ones(32000,dtype=np.float32);pcm[16000:]=-1',
    "c.write_features(sys.argv[2],pcm,base,None,'test.onnx')",
    "with np.load(sys.argv[2],allow_pickle=False) as saved: assert saved['bounds'].tolist()==[[0,900],[1100,2000]] and saved['vectors'].shape==(2,2)",
    "assert c.clustered(sys.argv[2],None)==base",
    "assert [r['speaker'] for r in c.clustered(sys.argv[2],2)['speakers']]==[0,1]",
  ].join('\n')
  execFileSync(python,['-c',verify,join(process.cwd(),'resources/audio'),file])
})
