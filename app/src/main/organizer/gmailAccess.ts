import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { GmailConnector, type GmailCodec } from './gmail'
import { GmailBrowser } from './gmailBrowser'
import type { GmailStatus } from '../../shared/gmail'
import type { Evidence } from '../../shared/organizer'

export interface MailReader { status(): GmailStatus; search(query: string, signal?: AbortSignal): Promise<Evidence[]> }

/** Explicit choice: a failed connection never silently switches to another account/provider. */
export class GmailAccess implements MailReader {
  readonly browser: GmailBrowser
  readonly oauth: GmailConnector
  private method: 'browser' | 'oauth'
  constructor(private profile: string, codec: GmailCodec) {
    this.browser = new GmailBrowser(join(profile, 'gmail-browser'))
    this.oauth = new GmailConnector(join(profile, 'gmail'), codec)
    this.method = this.oauth.status().connected ? 'oauth' : 'browser'
    try { const saved = JSON.parse(readFileSync(join(profile, 'gmail-method.json'), 'utf8')); if (saved.method === 'browser' || saved.method === 'oauth') this.method = saved.method } catch {}
  }
  private select(method: 'browser' | 'oauth') {
    this.method = method; mkdirSync(this.profile, { recursive: true, mode: 0o700 })
    writeFileSync(join(this.profile, 'gmail-method.json'), JSON.stringify({ method }), { mode: 0o600 })
  }
  status(): GmailStatus { return { ...(this.method === 'browser' ? this.browser : this.oauth).status(), method: this.method, oauth: this.oauth.status() } }
  search(query: string, signal?: AbortSignal) { return (this.method === 'browser' ? this.browser : this.oauth).search(query, signal) }
  configure(json: unknown) { this.oauth.configure(json) }
  async connect(open: (url: string) => Promise<void>) { await this.browser.disconnect(); this.select('oauth'); await this.oauth.connect(open); return this.status() }
  async connectBrowser() {
    if (this.oauth.status().connected || this.oauth.status().connecting) await this.oauth.disconnect()
    this.select('browser'); await this.browser.connect(); return this.status()
  }
  async verifyBrowser() { if (this.method !== 'browser') throw new Error('Gmail 연결 버튼으로 브라우저 방식을 먼저 선택하세요.'); await this.browser.verify(); return this.status() }
  async disconnect() { await Promise.all([this.browser.disconnect(), this.oauth.disconnect()]); return this.status() }
  async shutdown() { await this.browser.shutdown() }
}
