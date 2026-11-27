import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('mail capture without OAuth persists across restart and never starts AI', async () => {
  const profile=mkdtempSync(join(tmpdir(),'yogurt-gmail-ui-')),file=join(profile,'meeting.txt')
  writeFileSync(file,'회의 날짜는 메일로 확인하기로 했습니다.')
  writeFileSync(join(profile,'settings.json'),JSON.stringify({welcomed:true,language:'ko',openAtLogin:false,autoUpdate:false}))
  const launch=()=>electron.launch({args:[join(import.meta.dirname,'../out/main/index.js'),'--ozone-platform=x11'],env:{...process.env,YOGURT_FAKE:'0',YOGURT_USER_DATA:profile,YOGURT_BACKGROUND:'1',YOGURT_SYSTEM_LANGUAGES:'ko-KR'}})
  let app=await launch()
  const prepare=async()=>{
    await app.evaluate(({ipcMain,BrowserWindow})=>{
      ipcMain.removeHandler('setup:state');ipcMain.handle('setup:state',()=>({phase:'ready'}))
      ;(globalThis as any).__gmailAIStarts=0
      ipcMain.removeHandler('organizer:start');ipcMain.handle('organizer:start',()=>{(globalThis as any).__gmailAIStarts++;throw Error('AI must not run')})
      BrowserWindow.getAllWindows()[0].setContentSize(1040,800)
    })
    const page=await app.firstWindow();await page.reload();await expect(page.getByTestId('home')).toBeVisible();return page
  }
  try {
    let page=await prepare()
    const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
    await page.getByTestId('settings-open').click();await page.getByTestId('settings-section-sources').click()
    await expect(page.getByTestId('gmail-connection-state')).toHaveText('자동 메일 검색 · 연결 안 됨')
    await expect(page.getByTestId('gmail-open-browser')).toBeEnabled()
    await expect(page.getByTestId('gmail-import-client')).not.toBeVisible()
    await page.getByTestId('gmail-advanced').locator('summary').click()
    await expect(page.getByTestId('gmail-connect')).toBeDisabled()
    await expect(page.getByTestId('gmail-advanced')).toContainText('간편 로그인용 Google 앱 등록이 없습니다')
    await page.getByTestId('gmail-advanced').locator('summary').click()
    await page.screenshot({path:test.info().outputPath('gmail-settings.png')})
    await page.evaluate(()=>window.yogurt.nav.go('/meetings'))
    const job=await page.evaluate(path=>window.yogurt.imports.start({paths:[path],title:'메일 맥락 테스트'}),file)
    await expect.poll(()=>page.evaluate(id=>window.yogurt.imports.list().then(j=>j.find(x=>x.id===id)?.stage),job.id)).toBe('done')
    const id=await page.evaluate(id=>window.yogurt.imports.list().then(j=>j.find(x=>x.id===id)!.meetingId!),job.id)
    await page.evaluate(id=>{sessionStorage.setItem('organizer-prepare:'+id,'1');window.yogurt.nav.go('/note/'+id)},id)
    await expect(page.getByTestId('organizer-preflight')).toBeVisible()
    await expect(page.getByRole('checkbox',{name:'Gmail 자동 검색 · 연결 안 됨'})).toBeDisabled()
    await expect(page.getByRole('checkbox',{name:'Gmail 자동 검색 · 연결 안 됨'})).not.toBeChecked()
    await page.getByTestId('mail-context').locator('summary').click()
    await expect(page.getByLabel('관련 메일 검색어')).toHaveCount(0)
    await page.getByTestId('mail-title').fill('회의 일정 안내')
    await page.getByTestId('mail-url').fill('https://mail.google.com/mail/u/0/#inbox/abc')
    await page.getByTestId('mail-text').fill('발신: 교수 A\n일시: 11월 28일\n다음 회의는 12월 1일입니다. <script>alert(1)</script>')
    await page.getByTestId('mail-add').click()
    await expect(page.getByText('자료 읽음 · 회의 일정 안내')).toBeVisible()
    await expect(page.getByTestId('mail-text')).toHaveValue('')
    const saved=await page.evaluate(id=>window.yogurt.organizer.get(id),id)
    expect(saved.phase).toBe('idle');expect(saved.evidence).toHaveLength(1);expect(saved.evidence[0].text).toContain('12월 1일')
    await page.getByTestId('mail-text').fill('본문');await page.getByTestId('mail-url').fill('javascript:alert(1)')
    await page.getByTestId('mail-add').click()
    await expect(page.getByTestId('organizer-preflight').getByRole('alert')).toContainText('Gmail 메일 주소만')
    expect((await page.evaluate(id=>window.yogurt.organizer.get(id),id)).evidence).toHaveLength(1)
    await page.getByTestId('mail-context').locator('summary').click()
    await page.getByRole('button',{name:'자료만 저장',exact:true}).click()
    expect(await app.evaluate(()=>(globalThis as any).__gmailAIStarts)).toBe(0)
    await app.close();app=await launch();page=await prepare()
    expect((await page.evaluate(id=>window.yogurt.organizer.get(id),id)).evidence).toEqual(saved.evidence)
    await page.evaluate(id=>{sessionStorage.setItem('organizer-prepare:'+id,'1');window.yogurt.nav.go('/note/'+id)},id)
    await page.getByTestId('mail-context').locator('summary').click();await page.getByTestId('mail-text').scrollIntoViewIfNeeded()
    await page.screenshot({path:test.info().outputPath('gmail-mail-context.png')})
    await page.getByRole('button',{name:'회의 일정 안내 첨부 제외'}).click()
    await expect(page.getByText('자료 읽음 · 회의 일정 안내')).toHaveCount(0)
    expect((await page.evaluate(id=>window.yogurt.organizer.get(id),id)).evidence).toEqual([])
    expect(errors).toEqual([]);expect(await app.evaluate(()=>(globalThis as any).__gmailAIStarts)).toBe(0)
  } finally {await app.close()}
})
