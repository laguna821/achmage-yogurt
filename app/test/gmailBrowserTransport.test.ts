import { test, expect } from 'vitest'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChromePipe } from '../src/main/organizer/chromePipe'
import { browserCandidates } from '../src/main/organizer/gmailBrowser'
import { GMAIL_VIEW_SCRIPT, GMAIL_MESSAGE_SCRIPT } from '../src/main/organizer/gmailDom'

const executable = process.env.YOGURT_TEST_CHROME || browserCandidates()[0]
test.skipIf(!executable)('private CDP pipe reads only message regions, persists its isolated profile, and closes normally', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'yogurt-gmail-pipe-'))
  const server = createServer((_req, res) => res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(`<header id="gb" aria-label="Google Account: test@example.com"></header>
    <input name="q"><main role="main"><table><tr class="zA"><td data-legacy-thread-id="abcdef123456"><span class="bog">회의 안내</span></td></tr></table>
    <h2 class="hP">회의 안내</h2><div class="adn"><span email="sender@example.com" name="담당자"></span><span class="g3" title="2026-11-28"></span><div class="a3s">12월 1일 회의입니다. &lt;script&gt;not executable&lt;/script&gt;</div></div></main><aside>PRIVATE UNRELATED CONTENT</aside>`))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  let browser = new ChromePipe(executable, profile)
  try {
    const page = await browser.page(); await page.navigate(url)
    await expect.poll(() => page.evaluate<any>(GMAIL_VIEW_SCRIPT).then(v => v.rowCount)).toBe(1)
    const view = await page.evaluate<any>(GMAIL_VIEW_SCRIPT)
    expect(view).toMatchObject({ signedIn: true, account: 'test@example.com', threads: [{ id: 'abcdef123456', title: '회의 안내' }] })
    const mail = await page.evaluate<any>(GMAIL_MESSAGE_SCRIPT)
    expect(mail.messages[0]).toMatchObject({ sender: '담당자 sender@example.com', date: '2026-11-28' })
    expect(mail.messages[0].text).toContain('12월 1일'); expect(JSON.stringify(mail)).not.toContain('UNRELATED')
    await page.evaluate("localStorage.setItem('profile-persistence-test', 'ok')")
    await browser.close(); await browser.exited
    browser = new ChromePipe(executable, profile)
    const again = await browser.page(); await again.navigate(url)
    await expect.poll(() => again.evaluate("localStorage.getItem('profile-persistence-test')")).toBe('ok')
    await browser.close(); await browser.exited
  } finally { await browser.close(); server.close(); rmSync(profile, { recursive: true, force: true }) }
}, 30_000)
