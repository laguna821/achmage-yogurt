/**
 * The language people speak in meetings, picked in the note's footer or Settings → Language. English (the default) and Korean
 * tell whisper and Apple's speech the language, so nothing is guessed; Multi-language leaves whisper to hear which it is.
 * Not the interface's language, and not the one the notes are written in.
 */
export type Spoken = 'en' | 'ko' | 'multi'
export const SPOKEN: readonly Spoken[] = ['en', 'ko', 'multi']
export const spokenOf = (v: unknown): Spoken => (v === 'multi' || v === 'ko' ? v : 'en')
/** what whisper is told for each chunk: the selected language, or nothing (it detects, then keeps each track's language) */
export const whisperLanguage = (s: Spoken): string | undefined => (s === 'multi' ? undefined : s)
/** how many languages whisper can hear (whisper.cpp's g_lang list less Cantonese, which large-v3 added) */
export const WHISPER_LANGUAGES = 99
