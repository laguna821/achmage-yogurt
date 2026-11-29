import type { Track } from '../capture'
import type { Chunk } from './chunker'

/** File input is already complete: retain quiet voices and let the server's Silero VAD
 * decide what is speech. Bound memory/input length and cut near the quietest boundary
 * in the last two seconds. Unlike the live gate, no samples (including the tail) vanish. */
export function fileChunker(onChunk: (c: Chunk) => void) {
  const frame = 1600, maxFrames = 280, searchFrames = 20
  type State = { start: number; next: number | null; wins: Float32Array[]; energy: number[]; rest: Float32Array }
  const make = (): State => ({ start: 0, next: null, wins: [], energy: [], rest: new Float32Array(0) })
  const states: Record<Track, State> = { me: make(), them: make() }
  const emit = (track: Track, count: number) => {
    const st = states[track], wins = st.wins.splice(0, count)
    st.energy.splice(0, count)
    const samples = new Float32Array(wins.reduce((n, w) => n + w.length, 0))
    let offset = 0
    for (const w of wins) { samples.set(w, offset); offset += w.length }
    if (samples.length) onChunk({ track, startMs: st.start, samples })
    st.start += samples.length / 16
  }
  const flushTrack = (track: Track) => {
    const st = states[track]
    if (st.rest.length) { st.wins.push(st.rest); st.rest = new Float32Array(0) }
    emit(track, st.wins.length)
    st.next = null
  }
  return {
    push(track: Track, ms: number, input: Float32Array) {
      const st = states[track]
      if (st.next !== null && Math.abs(ms - st.next) > 1) flushTrack(track)
      if (st.next === null) st.start = ms
      st.next = ms + input.length / 16
      const buf = new Float32Array(st.rest.length + input.length)
      buf.set(st.rest); buf.set(input, st.rest.length)
      let i = 0
      for (; i + frame <= buf.length; i += frame) {
        const w = buf.slice(i, i + frame)
        st.wins.push(w); st.energy.push(w.reduce((n, x) => n + x * x, 0) / frame)
        if (st.wins.length >= maxFrames) {
          let cut = maxFrames - searchFrames
          for (let n = cut + 1; n < maxFrames; n++) {
            if (st.energy[n - 1] + st.energy[n] < st.energy[cut - 1] + st.energy[cut]) cut = n
          }
          emit(track, cut)
        }
      }
      st.rest = buf.slice(i)
    },
    flush() { flushTrack('me'); flushTrack('them') },
    isOpen: (track: Track) => !!(states[track].wins.length || states[track].rest.length),
  }
}
