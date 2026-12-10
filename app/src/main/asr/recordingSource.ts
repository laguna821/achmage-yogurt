import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { MEDIA_EXTS } from '../../shared/imports'
import type { AudioExt } from '../audio'
import type { AudioRange } from '../imports/tools'

type Tracks = Partial<Record<'me' | 'them', string>>
export type RetainedSource = { direct: true; tracks: Tracks } | { direct: false; file: string; range?: AudioRange }
type SourceFiles = { direct: boolean; file: string; sourceTracks?: Tracks; range?: AudioRange }
const numberedPart = /^(?:part\.\d+\.json|(?:me|them)\.\d+\.(?:m4a|ogg|wav))$/
const joinedBackup = /^[a-f\d-]{36}-(?:me|them)\.\d+\.(?:ogg|m4a|wav)$/i

function localPath(root: string, name: string, directory = false): string | undefined {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return
  let file = root
  const parts = name.split('/')
  for (const [i, part] of parts.entries()) {
    if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part)) return
    file = join(file, part)
    const s = lstatSync(file, { throwIfNoEntry: false })
    if (i < parts.length - 1 || directory) { if (!s?.isDirectory()) return }
    else if (!s?.isFile() || !s.size) return
  }
  return file
}

function names(root: string, sub: string): string[] {
  const dir = localPath(root, sub, true)
  return dir ? readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort() : []
}

function json(root: string, file: string) {
  const path = localPath(root, file)
  try { return path ? JSON.parse(readFileSync(path, 'utf8')) : undefined } catch { return }
}

export function hasRecordingParts(root: string): boolean {
  return !!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() && readdirSync(root).some(file => numberedPart.test(file))
}

function nativeTracks(dir: string, exts: AudioExt[]): Tracks {
  if (hasRecordingParts(dir)) throw new Error('녹음 조각을 합치지 못했습니다. 원음을 보존했습니다. 다시 시도해 주세요.')
  const tracks: Tracks = {}
  for (const track of ['me', 'them'] as const) {
    const name = exts.map(ext => track + '.' + ext).find(file => localPath(dir, file))
    if (name) tracks[track] = name
  }
  return tracks
}

export function directSource(dir: string, exts: AudioExt[]): SourceFiles {
  return openRetainedSource(dir, { direct: true, tracks: nativeTracks(dir, exts) })
}

function rangeFor(start: unknown, end: unknown): AudioRange | undefined {
  if (start == null && end == null) return
  if (start != null && (typeof start !== 'number' || !Number.isFinite(start) || start < 0) ||
      end != null && (typeof end !== 'number' || !Number.isFinite(end) || end <= Number(start ?? 0))) {
    throw new Error('보관된 영상의 원래 구간을 확인하지 못했습니다.')
  }
  return start || end ? { ...(start ? { start: Number(start) } : {}), ...(end ? { end: Number(end) } : {}) } : undefined
}

/** The queued plan contains only names inside the meeting. Imported links and old external paths are never opened. */
export function retainedSource(dir: string, exts: AudioExt[]): RetainedSource | undefined {
  const tracks = nativeTracks(dir, exts)
  const original = names(dir, 'original')
  // Appending to an imported note creates a new, joined timeline containing its original plus the live recording.
  if (tracks.me || (tracks.them && original.some(n => joinedBackup.test(n)))) return { direct: true, tracks }
  const source = json(dir, 'import-source.json')
  const video = source ? undefined : json(dir, 'video/state.json')?.metadata
  const media = original.filter(name => /^(?:\d+-|plaud-|youtube\.)/i.test(name) && MEDIA_EXTS.includes(extname(name).slice(1).toLowerCase()) && localPath(dir, 'original/' + name))
  const declared = new Set(Array.isArray(source?.assets) ? source.assets.map((asset: { name?: string } | null) => asset?.name) : [])
  const file = media.find(name => declared.has(name)) ?? media[0]
  const retainedVideo = !file && names(dir, 'video/media').find(name => /^source\.(mp4|mkv|webm)$/i.test(name) && localPath(dir, 'video/media/' + name))
  if (file || retainedVideo) {
    const youtube = !!source?.url || file?.startsWith('youtube.') || !!retainedVideo
    const range = youtube ? rangeFor(source?.start ?? (video?.startMs == null ? undefined : video.startMs / 1000),
      source?.end ?? (video?.endMs == null ? undefined : video.endMs / 1000)) : undefined
    return { direct: false, file: file ? 'original/' + file : 'video/media/' + retainedVideo, ...(range ? { range } : {}) }
  }
  if (tracks.them) return source || video || localPath(dir, 'import-transcript.json') ? { direct: false, file: tracks.them } : { direct: true, tracks }
}

/** Recheck a persisted plan on retry. A removed original or a symlink cannot silently select a different recording. */
export function openRetainedSource(dir: string, source: RetainedSource): SourceFiles {
  const resolve = (name: string) => {
    const file = localPath(dir, name)
    if (!file) throw new Error('보관한 원음을 찾을 수 없습니다. 홈에서 원본 파일을 다시 가져오세요.')
    return file
  }
  if (!source.direct) return { direct: false, file: resolve(source.file), ...(source.range ? { range: source.range } : {}) }
  const sourceTracks: Tracks = {}
  for (const track of ['me', 'them'] as const) {
    if (source.tracks[track]) sourceTracks[track] = resolve(source.tracks[track]!)
  }
  const file = sourceTracks.me ?? sourceTracks.them
  if (!file) throw new Error('최종 전사에 사용할 녹음 파일을 찾지 못했습니다.')
  return { direct: true, file, sourceTracks }
}
