import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {command} from '../imports/tools'
import {atomicJson, audioRuntime} from './fileProcessor'
import type {AcousticAnalysis} from './filePlan'

export type SpeakerServices={
  analyze?:(pcm:string,out:string,count:number|undefined,signal:AbortSignal,features?:string,baseline?:string)=>Promise<AcousticAnalysis>
  recluster?:(features:string,out:string,count:number|undefined,signal:AbortSignal)=>Promise<AcousticAnalysis>
}

async function analyze(pcm:string|undefined,out:string,count:number|undefined,signal:AbortSignal,features:string,baseline?:string) {
  const runtime=audioRuntime()
  const args=[runtime.script,'--out',out,'--features',features]
  if(pcm)args.push('--pcm',pcm)
  if(baseline)args.push('--baseline',baseline)
  if(count!==undefined)args.push('--speakers',String(count))
  await command(runtime.python,args,signal)
  return JSON.parse(readFileSync(out,'utf8')) as AcousticAnalysis
}

export async function fileSpeakerAnalysis(directory:string,getPcm:()=>Promise<string>,count:number|undefined,
    signal:AbortSignal,services:SpeakerServices,legacyBaseline?:string):Promise<AcousticAnalysis> {
  signal.throwIfAborted()
  const output=join(directory,'speakers-'+(count??'auto')+'.json')
  if(existsSync(output))return JSON.parse(readFileSync(output,'utf8')) as AcousticAnalysis
  const features=join(directory,'speaker-features-v1.npz')
  let analysis:AcousticAnalysis
  if(existsSync(features)) {
    analysis=services.recluster?await services.recluster(features,output,count,signal):await analyze(undefined,output,count,signal,features)
  } else {
    const saved=readdirSync(directory).filter(name=>/^speakers-(auto|\d+)\.json$/.test(name))
    const prior=saved.includes('speakers-auto.json')?'speakers-auto.json':saved[0]
    const baseline=prior?join(directory,prior):legacyBaseline
    analysis=await (services.analyze??analyze)(await getPcm(),output,count,signal,features,baseline)
  }
  signal.throwIfAborted()
  if(!existsSync(output))atomicJson(output,analysis)
  return analysis
}
