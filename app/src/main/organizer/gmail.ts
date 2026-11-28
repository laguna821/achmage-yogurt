import { createServer, type Server } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import type { Evidence } from '../../shared/organizer'
import type { GmailStatus } from '../../shared/gmail'
export type { GmailStatus } from '../../shared/gmail'

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'
type Token = { access_token: string; refresh_token?: string; expiresAt: number; account?: string }
export type GmailClient = { client_id: string; client_secret?: string }
export type GmailCodec = { available(): boolean; encode(s: string): Buffer; decode(b: Buffer): string }
const b64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8')
export function messageText(payload: any): string {
  if (payload.mimeType === 'text/plain' && payload.body?.data) return b64(payload.body.data)
  const parts = (payload.parts ?? []).map(messageText).filter(Boolean)
  if (parts.length) return parts.join('\n')
  return payload.mimeType === 'text/html' && payload.body?.data ? b64(payload.body.data).replace(/<[^>]*>/g, ' ') : ''
}
/** System-browser OAuth + PKCE + loopback. No cookie access or embedded OAuth. */
export class GmailConnector {
  private server?: Server
  private cancelLogin?: () => void
  private connecting = false
  private needsLogin = false
  private message = '자동 메일 검색은 Gmail 연결 후 사용할 수 있습니다.'
  private generation = 0
  private refresh?: Promise<Token>
  constructor(private dir: string, private codec: GmailCodec, private fetcher: typeof fetch = fetch, private publisherClient?: GmailClient) {}
  private path(name: string) { return join(this.dir, name) }
  private client(): GmailClient | undefined { try { return JSON.parse(readFileSync(this.path('client.json'), 'utf8')) } catch { return this.publisherClient?.client_id.endsWith('.apps.googleusercontent.com') ? this.publisherClient : undefined } }
  private token(): Token | undefined {
    if (!this.codec.available() || !existsSync(this.path('token.local'))) return
    try {
      const t = JSON.parse(this.codec.decode(readFileSync(this.path('token.local'))))
      if (typeof t.access_token !== 'string' || typeof t.expiresAt !== 'number') throw new Error('Invalid token')
      return t
    } catch { this.needsLogin = true; return }
  }
  private save(t: Token, generation: number) {
    if (generation !== this.generation) throw new Error('Gmail 연결이 취소되었습니다.')
    if (!this.codec.available()) throw new Error('운영체제의 보안 저장소를 사용할 수 없습니다.')
    const bytes = this.codec.encode(JSON.stringify(t))
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const temp = this.path('token.local.tmp'); writeFileSync(temp, bytes, { mode: 0o600 }); chmodSync(temp, 0o600); renameSync(temp, this.path('token.local'))
    this.needsLogin = false
  }
  status(): GmailStatus {
    const storageAvailable = this.codec.available(), t = this.token()
    if (t && !t.refresh_token && t.expiresAt <= Date.now()) this.needsLogin = true
    const connected = storageAvailable && !this.needsLogin && (!!t?.refresh_token || !!t && t.expiresAt > Date.now())
    return { method: 'oauth', clientSource: existsSync(this.path('client.json')) ? 'personal' : this.client() ? 'publisher' : undefined, configured: !!this.client(), connected, connecting: this.connecting, storageAvailable, needsLogin: this.needsLogin, account: t?.account,
      message: !storageAvailable ? '운영체제의 보안 저장소를 사용할 수 없어 로그인 저장을 중지했습니다. 시스템 키링을 활성화해야 합니다.' : this.needsLogin ? '연결이 만료됐거나 저장된 인증 정보를 읽지 못했습니다. Google에 다시 로그인하세요.' : !this.client() ? '배포용 Google 로그인 앱 등록이 아직 준비되지 않았습니다. Gmail 자동 연결은 등록 후 사용할 수 있습니다.' : this.message }
  }
  configure(json: unknown) {
    const root = json as any, c = root?.installed
    if (!c || typeof c.client_id !== 'string' || !c.client_id.endsWith('.apps.googleusercontent.com')) throw new Error('Google Desktop 앱 OAuth 클라이언트 JSON을 선택하세요.')
    if (this.connecting || existsSync(this.path('token.local'))) throw new Error('기존 Gmail 연결을 먼저 해제한 뒤 설정을 바꾸세요.')
    mkdirSync(this.dir, { recursive: true, mode: 0o700 }); writeFileSync(this.path('client.json'), JSON.stringify({ client_id: c.client_id, client_secret: typeof c.client_secret === 'string' ? c.client_secret : undefined }), { mode: 0o600 })
    this.message = '연결 준비가 됐습니다. Google 로그인을 진행하세요.'
  }
  private async revoke(t: Token): Promise<boolean> {
    try {
      const r = await this.fetcher('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh_token || t.access_token }), signal: AbortSignal.timeout(10_000) })
      // An invalid token is already unusable, but other errors are not a confirmed revocation.
      if (r.ok) return true
      if (r.status === 400) { const body = await r.json() as any; return body.error === 'invalid_token' }
    } catch { /* Local credentials are still removed; the UI offers Google's account page. */ }
    return false
  }
  async connect(open: (url: string) => Promise<void>): Promise<GmailStatus> {
    const client = this.client(); if (!client) throw new Error('배포용 Google 로그인 앱 등록이 아직 없습니다. Gmail 웹페이지를 여는 것만으로는 자동 검색 권한이 연결되지 않습니다.')
    if (!this.codec.available()) throw new Error('운영체제의 보안 저장소를 먼저 활성화하세요.')
    if (this.connecting) return this.status()
    if (existsSync(this.path('token.local'))) await this.disconnect()
    const generation = ++this.generation, controller = new AbortController()
    const verifier = randomBytes(32).toString('base64url'), state = randomBytes(24).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    this.connecting = true; this.message = '브라우저에서 Google 로그인과 읽기 권한을 확인하세요.'
    let redirect = '', timer: NodeJS.Timeout | undefined, used = false
    const stop = () => {
      clearTimeout(timer); controller.abort(); server.close()
      if (this.server === server) { this.server = undefined; this.connecting = false; this.cancelLogin = undefined }
    }
    const server = createServer(async (req, res) => {
      const url = new URL(req.url || '/', redirect)
      if (url.pathname !== '/callback' || req.method !== 'GET') { res.writeHead(404).end(); return }
      if (url.searchParams.get('state') !== state || used) { res.writeHead(400).end('Invalid OAuth state'); return }
      used = true
      const code = url.searchParams.get('code')
      if (!code || url.searchParams.has('error')) { this.message = 'Google 연결이 취소되었습니다.'; res.end('Cancelled. Return to Yogurt.'); stop(); return }
      let issued: Token | undefined
      try {
        const response = await this.fetcher('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}), code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) })
        const t = await response.json() as any
        if (!response.ok || !t.access_token) throw new Error('Google이 연결을 승인하지 않았습니다.')
        issued = { access_token: t.access_token, refresh_token: t.refresh_token, expiresAt: Date.now() + Number(t.expires_in || 3600) * 1000 }
        if (t.scope && !String(t.scope).split(' ').includes(GMAIL_SCOPE)) throw new Error('Gmail 읽기 권한이 없습니다.')
        if (generation !== this.generation) throw new Error('Cancelled')
        const profile = await this.fetcher('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { authorization: `Bearer ${issued.access_token}` }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) })
        if (!profile.ok) throw new Error('Gmail 계정을 확인하지 못했습니다.')
        issued.account = (await profile.json() as any).emailAddress
        this.save(issued, generation)
        this.message = 'Gmail 읽기 연결이 완료됐습니다.'; res.setHeader('content-type', 'text/html; charset=utf-8'); res.end('<h2>Gmail 연결 완료</h2><p>이 창을 닫고 Yogurt로 돌아가세요.</p>')
      } catch {
        if (issued) await this.revoke(issued)
        if (generation === this.generation) this.message = 'Gmail 연결을 완료하지 못했습니다. OAuth 설정과 권한을 확인하세요.'
        res.writeHead(400).end('Gmail connection failed. Return to Yogurt.')
      } finally { stop() }
    })
    this.server = server; this.cancelLogin = stop
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
      if (generation !== this.generation) { stop(); return this.status() }
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('로그인 창을 열지 못했습니다.')
      redirect = `http://127.0.0.1:${address.port}/callback`
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth'); auth.search = new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: GMAIL_SCOPE, access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256' }).toString()
      timer = setTimeout(() => { if (generation === this.generation) { this.generation++; this.message = '로그인 시간이 지나 연결을 취소했습니다.' }; stop() }, 180_000); timer.unref()
      await open(auth.toString()); return this.status()
    } catch (e) { if (generation === this.generation) this.generation++; stop(); throw e }
  }
  private invalidate(generation: number) {
    if (generation !== this.generation) return
    rmSync(this.path('token.local'), { force: true }); this.needsLogin = true
  }
  private async currentToken(): Promise<Token> {
    const t = this.token(), c = this.client(); if (!t || !c || this.needsLogin) throw new Error('Gmail 로그인이 필요합니다.')
    if (t.expiresAt > Date.now() + 60_000) return t
    const generation = this.generation
    if (!t.refresh_token) { this.invalidate(generation); throw new Error('Gmail에 다시 로그인하세요.') }
    if (this.refresh) return this.refresh
    const pending = (async () => {
      const response = await this.fetcher('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.client_id, ...(c.client_secret ? { client_secret: c.client_secret } : {}), refresh_token: t.refresh_token!, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(30_000) })
      const x = await response.json() as any
      if (!response.ok || !x.access_token) { if (x.error === 'invalid_grant') this.invalidate(generation); throw new Error('Gmail 로그인을 갱신하지 못했습니다. 연결 상태를 확인하세요.') }
      const token = { ...t, access_token: x.access_token, refresh_token: x.refresh_token || t.refresh_token, expiresAt: Date.now() + Number(x.expires_in || 3600) * 1000 }
      if (generation !== this.generation) { await this.revoke(token); throw new Error('Gmail 연결이 해제되었습니다.') }
      this.save(token, generation); return token
    })()
    this.refresh = pending
    try { return await pending } finally { if (this.refresh === pending) this.refresh = undefined }
  }
  private async request(path: string, signal?: AbortSignal): Promise<unknown> {
    if (!/^(profile|messages(?:\?|\/)[A-Za-z0-9_?=&%+.,~!'-]+)$/.test(path)) throw new Error('허용되지 않은 Gmail 읽기 경로입니다.')
    const generation = this.generation, t = await this.currentToken()
    if (generation !== this.generation) throw new Error('Gmail 연결이 해제되었습니다.')
    const response = await this.fetcher(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(30_000)]) })
    if (generation !== this.generation) throw new Error('Gmail 연결이 해제되었습니다.')
    if (!response.ok) { if (response.status === 401) this.invalidate(generation); throw new Error(`Gmail 읽기 실패 (${response.status})`) }
    return response.json()
  }
  async search(query: string, signal?: AbortSignal): Promise<Evidence[]> {
    if (!query.trim() || query.length > 400) throw new Error('관련 메일 검색어를 입력하세요.')
    const generation = this.generation
    const result = await this.request(`messages?q=${encodeURIComponent(query)}&maxResults=3`, signal) as any
    const output: Evidence[] = []
    for (const item of result.messages ?? []) {
      if (!/^[a-zA-Z0-9]+$/.test(item.id)) continue
      const msg = await this.request(`messages/${item.id}?format=full`, signal) as any
      const headers = msg.payload?.headers ?? [], header = (name: string) => headers.find((h: any) => String(h.name).toLowerCase() === name)?.value || ''
      const text = `제목: ${header('subject')}\n발신: ${header('from')}\n일시: ${header('date')}\n${messageText(msg.payload ?? {}).slice(0, 10_000)}`
      output.push({ id: `M${output.length + 1}`, provider: 'mail', title: header('subject') || 'Gmail 메시지', locator: `https://mail.google.com/mail/u/0/#all/${item.id}`, text, revision: createHash('sha256').update(text).digest('hex'), issueIds: [] })
    }
    if (generation !== this.generation) throw new Error('Gmail 연결이 해제되었습니다.')
    return output
  }
  async shutdown() { this.generation++; this.cancelLogin?.() }
  async disconnect() {
    const t = this.token(), hadToken = existsSync(this.path('token.local')), generation = ++this.generation
    this.cancelLogin?.(); this.refresh = undefined; this.needsLogin = false
    rmSync(this.path('token.local'), { force: true }); rmSync(this.path('token.local.tmp'), { force: true })
    this.message = '이 컴퓨터의 Gmail 연결을 해제했습니다.'
    const revoked = t ? await this.revoke(t) : !hadToken
    if (generation === this.generation) this.message = revoked ? 'Gmail 연결을 해제했습니다.' : '이 컴퓨터에서는 연결을 해제했습니다. Google 권한 해제를 확인하지 못했으므로 Google 계정의 연결 관리에서 해제해 주세요.'
    return this.status()
  }
}
