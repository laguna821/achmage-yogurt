export type GmailStatus = {
  method?: 'browser' | 'oauth'
  checking?: boolean
  browserLoginOpen?: boolean
  browserAvailable?: boolean
  browserName?: string
  oauth?: GmailStatus
  configured: boolean
  connected: boolean
  connecting: boolean
  storageAvailable: boolean
  needsLogin: boolean
  account?: string
  message: string
}

/** Explicit, user-selected mail content. A URL alone never grants mailbox access. */
export type SelectedMail = { title: string; text: string; url?: string }
