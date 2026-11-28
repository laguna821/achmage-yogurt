export type GmailStatus = {
  method?: 'oauth' | 'browser'
  checking?: boolean
  browserLoginOpen?: boolean
  browserAvailable?: boolean
  browserName?: string
  clientSource?: 'publisher' | 'personal'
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
