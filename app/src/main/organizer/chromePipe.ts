import { browserStorageArgs } from './browserStorage'
import { spawn, type ChildProcess } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'

/** Private inherited CDP pipes. No listening port, cookie APIs, or shared browser profile. */
export class ChromePipe {
  private child: ChildProcess
  private next = 0
  private pending = new Map<number, { resolve(v: any): void; reject(e: Error): void; timer: NodeJS.Timeout }>()
  private buffer = ''
  private ended = false
  readonly exited: Promise<void>
  constructor(executable: string, profile: string) {
    this.child = spawn(executable, [`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-mode', ...browserStorageArgs(), 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true })
    this.exited = new Promise(resolve => this.child.once('exit', () => { this.fail(); resolve() }))
    this.child.once('error', () => this.fail())
    ;(this.child.stdio[3] as Writable).on('error', () => this.fail())
    ;(this.child.stdio[4] as Readable).on('error', () => this.fail())
    const read = this.child.stdio[4] as Readable
    read.setEncoding('utf8'); read.on('data', (chunk: string) => {
      this.buffer += chunk
      if (this.buffer.length > 4_000_000) { this.fail(); void this.close(); return }
      for (;;) {
        const end = this.buffer.indexOf('\0'); if (end < 0) break
        const text = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1)
        try {
          const msg = JSON.parse(text), p = this.pending.get(msg.id)
          if (p) { clearTimeout(p.timer); this.pending.delete(msg.id); msg.error ? p.reject(new Error('Gmail 브라우저 명령을 처리하지 못했습니다.')) : p.resolve(msg.result) }
        } catch { /* unrelated/truncated notifications do not become application data */ }
      }
    })
  }
  private fail() { this.ended = true; for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Gmail 브라우저가 닫혔습니다. 로그인 창을 닫은 뒤 연결 확인을 눌러 주세요.')) }; this.pending.clear() }
  async call(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeout = 20_000): Promise<any> {
    if (this.ended) throw new Error('Gmail 브라우저가 닫혔습니다.')
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Gmail 브라우저 응답 시간이 초과됐습니다.')) }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      ;(this.child.stdio[3] as Writable).write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0', err => { if (err) this.fail() })
    })
  }
  async page() {
    const { targetId } = await this.call('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await this.call('Target.attachToTarget', { targetId, flatten: true })
    return new ChromePage(this, targetId, sessionId)
  }
  async close() {
    if (!this.ended) await this.call('Browser.close', {}, undefined, 5000).catch(() => {})
    await Promise.race([this.exited, new Promise<void>(r => { const t = setTimeout(r, 5000); t.unref() })])
    // Do not mass-kill or adopt other processes. Closing owned pipes releases the control channel.
    ;(this.child.stdio[3] as Writable).destroy(); (this.child.stdio[4] as Readable).destroy()
    this.fail()
  }
}
export class ChromePage {
  constructor(private pipe: ChromePipe, private target: string, private session: string) {}
  async navigate(url: string) {
    const result = await this.pipe.call('Page.navigate', { url }, this.session)
    if (result.errorText) throw new Error('Gmail 페이지를 불러오지 못했습니다. 인터넷 연결을 확인하세요.')
  }
  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.pipe.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, this.session)
    if (result.exceptionDetails) throw new Error('Gmail 화면을 읽지 못했습니다.')
    return result.result?.value as T
  }
  async close() { await this.pipe.call('Target.closeTarget', { targetId: this.target }).catch(() => {}) }
}
