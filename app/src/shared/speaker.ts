/** A single microphone may capture several independently identified voices in the same room. */
export function isOwnMicVoice(row: { track: string; speaker?: string | null }): boolean {
  return row.track === 'me' && (!row.speaker || row.speaker === 'me')
}
