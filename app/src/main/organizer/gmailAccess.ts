import { join } from 'node:path'
import { GmailConnector, type GmailCodec, type GmailClient } from './gmail'
import type { GmailStatus } from '../../shared/gmail'
import type { Evidence } from '../../shared/organizer'

export interface MailReader { status(): GmailStatus; search(query: string, signal?: AbortSignal): Promise<Evidence[]> }
declare const __GMAIL_CLIENT__: GmailClient | null
/** All login URLs are dispatched by the host through the OS default browser. */
export class GmailAccess extends GmailConnector {
  constructor(profile: string, codec: GmailCodec) {
    super(join(profile, 'gmail'), codec, fetch, typeof __GMAIL_CLIENT__ !== 'undefined' ? __GMAIL_CLIENT__ || undefined : undefined)
  }
}
