import { join } from 'node:path'
import { GmailBrowser } from './gmailBrowser'
import type { GmailStatus } from '../../shared/gmail'
import type { Evidence } from '../../shared/organizer'

export interface MailReader { status(): GmailStatus; search(query: string, signal?: AbortSignal): Promise<Evidence[]> }
/** A dedicated, persistent browser profile; no Google Cloud setup or borrowed cookies. */
export class GmailAccess extends GmailBrowser {
  constructor(profile: string) {
    super(join(profile, 'gmail-browser'))
    // Previously verified sessions are checked again after every app restart.
    if (this.status().connected) void this.verify()
  }
}
