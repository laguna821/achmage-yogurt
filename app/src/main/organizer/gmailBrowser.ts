import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import { createHash } from 'node:crypto'
import { browserStorageArgs } from './browserStorage'
import { ChromePipe, type ChromePage } from './chromePipe'
import { GMAIL_VIEW_SCRIPT, GMAIL_MESSAGE_SCRIPT, type gmailView, type gmailMessage } from './gmailDom'
import type { GmailStatus } from '../../shared/gmail'
import type { Evidence } from '../../shared/organizer'

type Settings = { executable?: string; enabled?: boolean; verifiedAt?: number; account?: string; loginPid?: number }
const origin = 'https://mail.google.com'
const delay = (ms: number) => new Promise(r => setTimeout(r, ms))
export function browserCandidates(): string[] {
  const home = homedir(), local = process.env.LOCALAPPDATA || '', program = process.env.PROGRAMFILES || 'C:\\Program Files'
  const standard = process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : process.platform === 'win32' ? [join(program, 'Google/Chrome/Application/chrome.exe'), join(local, 'Google/Chrome/Application/chrome.exe'), join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome', '/usr/bin/microsoft-edge']
  if (process.platform === 'linux') standard.push(join(home, '.local/share/achmage-yogurt/browser/google-chrome/opt/google/chrome/chrome'))
  return standard.filter(existsSync)
}
export class GmailBrowser {
  private settings: Settings = {}
  private login?: ChildProcess
  private pipe?: ChromePipe
  private checking = false
  private message = 'Gmail을 한 번 연결하면 정리할 때 관련 메일을 직접 찾습니다.'
  private generation = 0
  private tail: Promise<unknown> = Promise.resolve()
  private idle?: NodeJS.Timeout
  private shuttingDown = false
  private deleting = false
  constructor(private root: string) { try { this.settings = JSON.parse(readFileSync(join(root, 'connection.json'), 'utf8')) } catch {} }
  private previousLoginOpen() {
    const pid = this.settings.loginPid
    if (!Number.isSafeInteger(pid) || !pid || pid <= 0) return false
    try { process.kill(pid, 0); return true } catch { return false }
  }
  private profile() { return join(this.root, 'profile') }
  private executable() { return this.settings.executable && !this.settings.executable.includes('agent-browser/browsers') && existsSync(this.settings.executable) ? this.settings.executable : browserCandidates()[0] }
  private save() { mkdirSync(this.root, { recursive: true, mode: 0o700 }); writeFileSync(join(this.root, 'connection.json'), JSON.stringify(this.settings), { mode: 0o600 }) }
  private serial<T>(fn: () => Promise<T>): Promise<T> { const next = this.tail.then(fn); this.tail = next.catch(() => {}); return next }
  status(): GmailStatus {
    const executable = this.executable(), loginOpen = !!this.login || this.previousLoginOpen()
    return { method: 'browser', configured: !!executable, connected: !!this.settings.enabled && !!this.settings.verifiedAt && !this.checking && !loginOpen, connecting: loginOpen || this.checking, checking: this.checking, browserLoginOpen: loginOpen, browserAvailable: !!executable, browserName: executable ? basename(executable) : undefined, storageAvailable: true, needsLogin: !!this.settings.enabled && !this.settings.verifiedAt && !loginOpen && !this.checking, account: this.settings.account, message: loginOpen && !this.login ? '이전에 열린 Gmail 창에서 로그인을 마치고 창을 닫은 뒤 연결 확인을 눌러 주세요.' : this.message }
  }
  choose(executable: string) {
    if (this.login || this.previousLoginOpen() || this.checking || this.pipe) throw new Error('Gmail 연결을 해제한 뒤 브라우저를 변경하세요.')
    if (!existsSync(executable)) throw new Error('브라우저 실행 파일을 찾지 못했습니다.')
    this.settings.executable = executable; this.save(); return this.status()
  }
  private async closePipe() { clearTimeout(this.idle); const pipe = this.pipe; this.pipe = undefined; await pipe?.close() }
  private async browser() {
    if (this.login || this.previousLoginOpen()) throw new Error('Google 로그인을 마친 뒤 열린 Gmail 창을 닫아 주세요.')
    if (this.shuttingDown) throw new Error('앱을 종료하고 있습니다.')
    const exe = this.executable(); if (!exe) throw new Error('Chrome 또는 Edge를 설치하거나 브라우저 실행 파일을 지정하세요.')
    mkdirSync(this.profile(), { recursive: true, mode: 0o700 }); chmodSync(this.root, 0o700); chmodSync(this.profile(), 0o700)
    clearTimeout(this.idle)
    return this.pipe ??= new ChromePipe(exe, this.profile())
  }
  private armIdle() { clearTimeout(this.idle); this.idle = setTimeout(() => void this.serial(() => this.closePipe()), 60_000); this.idle.unref() }
  async connect() {
    if (this.deleting) throw new Error('열린 Gmail 창을 먼저 닫아 연결 해제를 완료하세요.')
    if (this.login || this.previousLoginOpen() || this.checking) return this.status()
    const generation = ++this.generation
    return this.serial(async () => {
      await this.closePipe()
      if (generation !== this.generation) return this.status()
      const executable = this.executable(); if (!executable) throw new Error('Gmail 로그인 창을 열려면 Chrome 또는 Edge가 필요합니다. 브라우저 설치 버튼으로 설치한 뒤 다시 연결하세요.')
      this.settings.executable = executable; this.settings.enabled = true; delete this.settings.verifiedAt; this.save()
      mkdirSync(this.profile(), { recursive: true, mode: 0o700 }); chmodSync(this.profile(), 0o700)
      // User authenticates in an ordinary full browser. No automation/debugging/auth bypass flags.
      const child = spawn(executable, [`--user-data-dir=${this.profile()}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', ...browserStorageArgs(), `${origin}/mail/u/0/`], { stdio: 'ignore', windowsHide: false })
      this.login = child; this.settings.loginPid = child.pid; this.save(); this.message = '열린 브라우저에서 Google 로그인 후 Gmail 받은편지함이 보이면 그 창을 닫아 주세요. 이어서 연결을 확인합니다.'
      child.once('error', () => { if (this.login === child) { this.login = undefined; delete this.settings.loginPid; this.save(); this.message = '브라우저를 실행하지 못했습니다. 실행 파일을 확인하세요.' } })
      child.once('exit', (code) => {
        if (this.login !== child) return
        this.login = undefined; delete this.settings.loginPid; this.save()
        if (this.deleting) { void this.serial(async () => { rmSync(this.profile(), { recursive: true, force: true }); this.deleting = false; this.message = 'Yogurt의 Gmail 로그인 정보를 삭제했습니다.' }); return }
        if (code !== 0 && code !== null && generation === this.generation) { this.message = '로그인 창이 정상적으로 종료되지 않았습니다. Gmail 연결을 다시 눌러 주세요.'; return }
        if (generation === this.generation && !this.shuttingDown) void this.verify().catch(() => {})
      })
      return this.status()
    })
  }
  private async waitView(page: ChromePage, generation: number, match: (v: ReturnType<typeof gmailView>) => boolean, signal?: AbortSignal) {
    const end = Date.now() + 45_000
    while (Date.now() < end) {
      if (generation !== this.generation || signal?.aborted) throw new Error('Gmail 읽기를 중단했습니다.')
      const v = await page.evaluate<ReturnType<typeof gmailView>>(GMAIL_VIEW_SCRIPT).catch(() => undefined)
      if (v?.origin === 'https://accounts.google.com') { const expired = !!this.settings.verifiedAt; delete this.settings.verifiedAt; this.save(); throw new Error(expired ? 'Google 로그인이 만료됐습니다. Gmail 연결을 다시 눌러 주세요.' : 'Google 로그인이 완료되지 않았습니다. Gmail 연결을 눌러 받은편지함까지 로그인한 뒤 창을 닫아 주세요.') }
      if (v?.origin === origin && match(v)) return v
      await delay(250)
    }
    throw new Error('Gmail 화면을 확인하지 못했습니다. 로그인·인터넷 상태를 확인하고 다시 연결하세요.')
  }
  async verify() {
    if (this.deleting) throw new Error('열린 Gmail 창을 먼저 닫아 연결 해제를 완료하세요.')
    if (this.login || this.previousLoginOpen()) { this.message = '로그인을 마친 Gmail 창을 먼저 닫아 주세요.'; return this.status() }
    if (this.checking) return this.status()
    const generation = this.generation; this.checking = true; this.message = '저장된 로그인으로 Gmail 검색 화면을 확인하고 있습니다.'
    return this.serial(async () => {
      let page: ChromePage | undefined
      try {
        page = await (await this.browser()).page(); await page.navigate(`${origin}/mail/u/0/#search/${encodeURIComponent('in:anywhere')}`)
        const v = await this.waitView(page, generation, v => v.signedIn && !!v.account && (v.rowCount > 0 || v.empty))
        if (generation !== this.generation) throw new Error('Gmail 연결을 취소했습니다.')
        this.settings.enabled = true; this.settings.verifiedAt = Date.now(); this.settings.account = v.account; this.save()
        this.message = 'Gmail 연결 완료 · 저장된 로그인으로 메일 검색 화면을 확인했습니다.'
      } catch (e) { if (generation === this.generation) { delete this.settings.verifiedAt; this.save(); this.message = e instanceof Error ? e.message : 'Gmail 연결을 확인하지 못했습니다.' }; await this.closePipe() }
      finally { await page?.close(); this.checking = false; this.armIdle() }
      return this.status()
    })
  }
  async search(query: string, signal?: AbortSignal): Promise<Evidence[]> {
    if (typeof query !== 'string' || !query.trim() || query.length > 400) throw new Error('메일 검색어를 400자 이내로 입력하세요.')
    if (!this.status().connected) throw new Error('설정에서 Gmail을 먼저 연결하세요.')
    const generation = this.generation
    return this.serial(async () => {
      let page: ChromePage | undefined
      try {
        if (generation !== this.generation || !this.settings.enabled) throw new Error('Gmail 연결을 해제했습니다.')
        page = await (await this.browser()).page()
        const hash = `#search/${encodeURIComponent(query)}`
        await page.navigate(`${origin}/mail/u/0/${hash}`)
        const view = await this.waitView(page, generation, v => v.signedIn && v.hash === hash && (v.rowCount > 0 || v.empty), signal)
        if (!view.account || view.account !== this.settings.account) { delete this.settings.verifiedAt; this.save(); throw new Error('Gmail 계정이 변경됐습니다. 설정에서 연결 확인을 다시 눌러 주세요.') }
        if (view.empty && !view.rowCount) return []
        const rows = view.threads
        if (!rows.length || rows.some(r => !/^[a-f0-9]{8,64}$/i.test(r.id))) throw new Error('Gmail 검색 결과의 메일 주소를 읽지 못했습니다. 화면 구조 확인이 필요합니다.')
        const result: Evidence[] = []
        for (const row of rows) {
          if (generation !== this.generation || signal?.aborted) throw new Error('Gmail 읽기를 중단했습니다.')
          await page.close(); page = await (await this.browser()).page()
          const locator = `${origin}/mail/u/0/#all/${row.id}`; await page.navigate(locator)
          await this.waitView(page, generation, v => v.signedIn, signal)
          let mail: ReturnType<typeof gmailMessage> | undefined
          const end = Date.now() + 20_000
          while (Date.now() < end) {
            if (generation !== this.generation || signal?.aborted) throw new Error('Gmail 읽기를 중단했습니다.')
            mail = await page.evaluate<ReturnType<typeof gmailMessage>>(GMAIL_MESSAGE_SCRIPT)
            if (mail.origin === origin && mail.messages.length) break
            await delay(250)
          }
          if (!mail || mail.origin !== origin || !mail.messages.length) throw new Error('메일 본문을 읽지 못했습니다. 확인하지 못한 내용은 정리 근거로 쓰지 않습니다.')
          const title = mail.subject || row.title
          const text = `제목: ${title}\n` + mail.messages.map(m => `발신: ${m.sender}\n일시: ${m.date}\n${m.text}`).join('\n\n').slice(0, 20_000)
          result.push({ id: `M${result.length + 1}`, provider: 'mail', title, text, locator, revision: createHash('sha256').update(text).digest('hex'), issueIds: [] })
        }
        if (generation !== this.generation) throw new Error('Gmail 연결을 해제했습니다.')
        return result
      } catch (e) { this.message = e instanceof Error ? e.message : 'Gmail 읽기 실패'; throw e }
      finally { await page?.close(); this.armIdle() }
    })
  }
  async disconnect() {
    if (!this.login && this.previousLoginOpen()) throw new Error('이전에 열린 Gmail 창을 닫은 뒤 연결 해제를 다시 눌러 주세요. 사용 중인 로그인 프로필은 지우지 않습니다.')
    ++this.generation; this.settings.enabled = false; delete this.settings.verifiedAt; delete this.settings.account; this.save()
    this.message = this.login ? '연결을 해제했습니다. 열린 Gmail 창을 닫으면 이 앱의 로그인 정보도 삭제합니다.' : 'Gmail 연결을 해제하고 이 앱의 로그인 정보를 삭제했습니다.'
    if (this.login) this.deleting = true
    await this.serial(async () => { await this.closePipe(); if (!this.login) rmSync(this.profile(), { recursive: true, force: true }) })
    return this.status()
  }
  async shutdown() { this.shuttingDown = true; ++this.generation; await this.closePipe() }
}
