import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const state = vi.hoisted(() => ({ authenticated: true, child: undefined as any, pages: [] as string[], invalid: false, account: 'fixture@example.com', spawnArgs: [] as string[] }))
vi.mock('node:child_process', async () => ({ spawn: (_exe: string, args: string[]) => { state.spawnArgs = args; state.child = new (awaitEmitter())(); return state.child } }))
// Hoisted mock only calls this after imports are initialized.
function awaitEmitter() { return EventEmitter }
vi.mock('../src/main/organizer/chromePipe', () => ({ ChromePipe: class {
  async close() {}
  async page() { let url = 'about:blank'; return {
    async navigate(value: string) { url = value; state.pages.push(url) }, async close() {},
    async evaluate(script: string) {
      const loc = new URL(url)
      if (!state.authenticated) return { origin: 'https://accounts.google.com' }
      if (script.includes('function gmailView')) return { origin: loc.origin, hash: loc.hash, signedIn: true, account: state.account, rowCount: 1, threads: [{ id: state.invalid ? 'https://evil.example' : 'abcdef123456', title: '회의 일정' }], empty: false }
      return { origin: loc.origin, subject: '회의 일정', messages: [{ sender: '담당자', date: '2026-11-28', text: '12월 1일 오후에 회의합니다.' }] }
    }
  } }
} }))
import { GmailBrowser } from '../src/main/organizer/gmailBrowser'
let dir: string, browser: GmailBrowser
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yogurt-gmail-browser-')); browser = new GmailBrowser(dir); const exe = join(dir, 'fake-chrome'); writeFileSync(exe, 'fixture'); browser.choose(exe); state.authenticated = true; state.invalid = false; state.account = 'fixture@example.com'; state.pages = [] })
afterEach(async () => { await browser.shutdown(); rmSync(dir, { recursive: true, force: true }) })
test('ordinary login is not called connected; verification then saved session enables direct search', async () => {
  expect(browser.status().connected).toBe(false)
  await browser.connect()
  expect(browser.status()).toMatchObject({ connected: false, browserLoginOpen: true })
  expect(state.spawnArgs.some(a => /debugging|AutomationControlled|password-store/.test(a))).toBe(false)
  state.child.emit('exit', 0)
  await expect.poll(() => browser.status().connected).toBe(true)
  const result = await browser.search('after:2026/11/01 회의')
  expect(result[0]).toMatchObject({ provider: 'mail', title: '회의 일정', locator: 'https://mail.google.com/mail/u/0/#all/abcdef123456' })
  expect(result[0].text).toContain('12월 1일')
  expect(state.pages).toContain('https://mail.google.com/mail/u/0/#search/after%3A2026%2F11%2F01%20%ED%9A%8C%EC%9D%98')
  expect(new GmailBrowser(dir).status()).toMatchObject({ connected: true, account: 'fixture@example.com' })
  await browser.disconnect(); expect(browser.status().connected).toBe(false); expect(existsSync(join(dir, 'profile'))).toBe(false)
  await expect(browser.search('회의')).rejects.toThrow('먼저 연결')
})
test('login redirect is a failure, never a successful connection', async () => {
  state.authenticated = false; await browser.verify()
  expect(browser.status()).toMatchObject({ connected: false, checking: false })
  expect(browser.status().message).toContain('로그인이 완료되지')
})
test('does not navigate untrusted thread identifiers and invalidates expired login', async () => {
  await browser.verify(); state.invalid = true
  await expect(browser.search('회의')).rejects.toThrow('메일 주소')
  expect(state.pages.every(p => p.startsWith('https://mail.google.com/'))).toBe(true)
  state.authenticated = false
  await expect(browser.search('회의')).rejects.toThrow('로그인이 만료')
  expect(browser.status().connected).toBe(false)
})
test('disconnect during user login defers deletion and never marks later exit connected', async () => {
  await browser.connect(); mkdirSync(join(dir, 'profile'), { recursive: true }); writeFileSync(join(dir, 'profile', 'fixture'), 'local')
  await browser.disconnect(); expect(browser.status().connected).toBe(false); expect(existsSync(join(dir, 'profile'))).toBe(true)
  state.child.emit('exit', 0)
  await expect.poll(() => existsSync(join(dir, 'profile'))).toBe(false)
  expect(browser.status().connected).toBe(false)
})

test('restart never deletes a profile while its previously opened login process is alive', async () => {
  mkdirSync(join(dir, 'profile'), { recursive: true }); writeFileSync(join(dir, 'profile', 'fixture'), 'keep')
  writeFileSync(join(dir, 'connection.json'), JSON.stringify({ executable: join(dir, 'fake-chrome'), enabled: true, loginPid: process.pid }))
  const restarted = new GmailBrowser(dir)
  expect(restarted.status()).toMatchObject({ connected: false, browserLoginOpen: true })
  await expect(restarted.disconnect()).rejects.toThrow('사용 중인 로그인 프로필')
  expect(existsSync(join(dir, 'profile', 'fixture'))).toBe(true)
  await restarted.shutdown()
})

test('changed Google account invalidates connection before returning mail', async () => {
  await browser.verify(); state.account = 'different@example.com'
  await expect(browser.search('회의')).rejects.toThrow('계정이 변경')
  expect(browser.status().connected).toBe(false)
})
test('reconnect during deferred deletion never reuses a soon-to-be-deleted login', async () => {
  await browser.connect(); await browser.disconnect()
  await expect(browser.connect()).rejects.toThrow('연결 해제')
  await expect(browser.verify()).rejects.toThrow('연결 해제')
  state.child.emit('exit', 0)
})
