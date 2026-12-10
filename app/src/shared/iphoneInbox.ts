export type IphoneRecording = {
  id: string
  title: string
  bytes: number
  durationMs: number
  receivedAt: number
  status: 'received' | 'transcribing' | 'transcribed' | 'organizing' | 'done' | 'asr-error' | 'organize-error'
  message?: string
  meetingId?: string
}

export type IphoneInboxState = {
  folder: string | null
  autoOrganize: boolean
  pending: number
  message?: string
  recordings: IphoneRecording[]
}

export type IphoneSetupLink = { url: string; expiresAt: number; installable: boolean }

export type IphoneInboxAPI = {
  state(): Promise<IphoneInboxState>
  chooseFolder(): Promise<boolean>
  disconnect(): Promise<void>
  setAutoOrganize(on: boolean): Promise<void>
  scan(): Promise<void>
  process(id: string): Promise<void>
  setupLink(): Promise<IphoneSetupLink>
  onChange(callback: () => void): () => void
}
