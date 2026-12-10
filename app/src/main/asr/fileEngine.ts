import {existsSync, mkdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {atomicJson} from './fileProcessor'

export type FileEngine = 'nano' | 'whisper'
export const fileEngineOf = (settings:{fileAsrEngine?:FileEngine;asrModel?:string}):FileEngine =>
  settings.fileAsrEngine ?? (settings.asrModel ? 'whisper' : 'nano')

export type EngineSelection = {engine:FileEngine; language?:string; whisperModel?:string}
export function pinnedFileEngine(dir:string, selected:EngineSelection):EngineSelection {
  const path=join(dir,'engine.json')
  if(existsSync(path)){
    const saved=JSON.parse(readFileSync(path,'utf8')) as EngineSelection
    if(saved.engine!=='nano' && saved.engine!=='whisper')throw new Error('저장된 전사 엔진을 확인할 수 없습니다.')
    return saved
  }
  mkdirSync(dir,{recursive:true,mode:0o700})
  const legacy=join(dir,'manifest.json')
  if(existsSync(legacy)){
    const info=JSON.parse(readFileSync(legacy,'utf8')).identity
    selected={engine:'whisper',language:info.language==='auto'?undefined:info.language,whisperModel:info.model.name}
  }
  atomicJson(path,selected)
  return selected
}
