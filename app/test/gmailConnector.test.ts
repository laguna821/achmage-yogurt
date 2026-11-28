import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GmailConnector, GMAIL_SCOPE, messageText, type GmailCodec } from '../src/main/organizer/gmail'
const testCodec: GmailCodec = { available: () => true, encode: s => Buffer.from(s), decode: b => b.toString() }
const dirs:string[]=[]
afterEach(()=>dirs.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})))
describe('native Gmail read-only connection',()=>{
  it('uses PKCE and a checked loopback state, persists login and reads only the selected messages',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'yogurt-gmail-'));dirs.push(dir);const requests:{url:string;method:string}[]=[]
    const fetcher:typeof fetch=async(input,init)=>{
      const url=String(input);requests.push({url,method:init?.method||'GET'})
      if(url.includes('oauth2.googleapis.com/token')){expect(String(init?.body)).toContain('code_verifier=');return Response.json({access_token:'TEST_ACCESS',refresh_token:'TEST_REFRESH',expires_in:3600,scope:GMAIL_SCOPE})}
      if(url.endsWith('/profile'))return Response.json({emailAddress:'test@example.com'})
      if(url.includes('/messages?'))return Response.json({messages:[{id:'abcd1234'}]})
      return Response.json({payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'워크숍 일정'}],body:{data:Buffer.from('1월 12일 제안').toString('base64url')}}})
    }
    const client=new GmailConnector(dir,testCodec,fetcher);client.configure({installed:{client_id:'test.apps.googleusercontent.com',client_secret:'TEST_CLIENT'}})
    let auth!:URL;await client.connect(async url=>{auth=new URL(url)})
    expect(auth.searchParams.get('scope')).toBe(GMAIL_SCOPE);expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
    const callback=new URL(auth.searchParams.get('redirect_uri')!);callback.search=new URLSearchParams({code:'TEST_CODE',state:'bad'}).toString()
    expect((await fetch(callback)).status).toBe(400);expect(client.status().connected).toBe(false)
    callback.searchParams.set('state',auth.searchParams.get('state')!);expect((await fetch(callback)).status).toBe(200)
    expect(client.status()).toMatchObject({connected:true,account:'test@example.com'})
    const evidence=await client.search('after:2026/11/01 워크숍');expect(evidence[0].text).toContain('1월 12일 제안')
    expect(requests.filter(r=>r.url.includes('gmail.googleapis.com')).every(r=>r.method==='GET')).toBe(true)
    await client.disconnect();expect(client.status().connected).toBe(false);expect(requests.some(r=>r.url.endsWith('/revoke') && r.method==='POST')).toBe(true);expect(existsSync(join(dir,'token.local'))).toBe(false)
  })
  it('ignores binary attachments while extracting a message body',()=>{
    expect(messageText({mimeType:'image/png',body:{data:Buffer.from('binary').toString('base64url')}})).toBe('')
  })
})

import { secureGmailCodec } from '../src/main/organizer/gmailStorage'
const seed = (fetcher: typeof fetch, expiresAt = Date.now() + 3_600_000) => {
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-gmail-lifecycle-')); dirs.push(dir)
  const client = new GmailConnector(dir, testCodec, fetcher)
  client.configure({ installed: { client_id: 'test.apps.googleusercontent.com' } })
  writeFileSync(join(dir, 'token.local'), JSON.stringify({ access_token: 'TEST_ACCESS', refresh_token: 'TEST_REFRESH', expiresAt }))
  return { client, dir }
}
it('refuses insecure OS storage and rejects legacy plaintext', async () => {
  const storage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text', encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() }
  const codec = secureGmailCodec(storage, 'linux')
  expect(codec.available()).toBe(false)
  expect(() => codec.encode('secret')).toThrow('보안 저장소')
  expect(() => codec.decode(Buffer.from([0, 1]))).toThrow('보안 저장소')
  storage.getSelectedStorageBackend = () => 'gnome_libsecret'
  expect(codec.available()).toBe(true)
  expect(() => codec.decode(Buffer.concat([Buffer.from([0]), Buffer.from('secret')]))).toThrow('다시 연결')
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-gmail-no-store-')); dirs.push(dir)
  const client = new GmailConnector(dir, { ...testCodec, available: () => false }, async () => { throw Error('Network must not run') })
  client.configure({ installed: { client_id: 'test.apps.googleusercontent.com' } })
  await expect(client.connect(async () => { throw Error('Browser must not open') })).rejects.toThrow('보안 저장소')
  expect(client.status()).toMatchObject({ connected: false, storageAvailable: false })
  expect(existsSync(join(dir, 'token.local'))).toBe(false)
})
it('invalid_grant marks reauthentication; temporary network errors preserve saved credentials', async () => {
  const expired = seed(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }), 1)
  await expect(expired.client.search('일정')).rejects.toThrow('갱신')
  expect(expired.client.status()).toMatchObject({ connected: false, needsLogin: true })
  expect(existsSync(join(expired.dir, 'token.local'))).toBe(false)
  const offline = seed(async () => { throw Error('offline') }, 1)
  await expect(offline.client.search('일정')).rejects.toThrow('offline')
  expect(existsSync(join(offline.dir, 'token.local'))).toBe(true)
  expect(offline.client.status().needsLogin).toBe(false)
})
it('removes local login even when Google revocation is unavailable and reports the distinction', async () => {
  const { client, dir } = seed(async () => { throw Error('offline') })
  await client.disconnect()
  expect(client.status().message).toContain('Google 권한 해제를 확인하지 못했')
  expect(existsSync(join(dir, 'token.local'))).toBe(false)
})
it('disconnect during refresh cannot recreate a saved login or return mail', async () => {
  let finish!: (r: Response) => void, entered!: () => void
  const enteredPromise = new Promise<void>(r => { entered = r })
  const { client, dir } = seed(async url => {
    if (String(url).endsWith('/revoke')) return new Response(null, { status: 200 })
    entered(); return new Promise<Response>(r => { finish = r })
  }, 1)
  const search = client.search('일정').catch(e => e)
  await enteredPromise
  await client.disconnect()
  finish(Response.json({ access_token: 'LATE_ACCESS', expires_in: 3600 }))
  expect(String(await search)).toContain('해제')
  expect(existsSync(join(dir, 'token.local'))).toBe(false)
  expect(client.status().connected).toBe(false)
})
it('disconnect during authorization rejects late credentials and revokes the issued grant', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yogurt-gmail-cancel-')); dirs.push(dir)
  let finish!: (r: Response) => void, entered!: () => void, revoked = false
  const enteredPromise = new Promise<void>(r => { entered = r })
  const client = new GmailConnector(dir, testCodec, async url => {
    if (String(url).endsWith('/revoke')) { revoked = true; return new Response(null, { status: 200 }) }
    entered(); return new Promise<Response>(r => { finish = r })
  })
  client.configure({ installed: { client_id: 'test.apps.googleusercontent.com' } })
  let auth!: URL; await client.connect(async url => { auth = new URL(url) })
  const callback = new URL(auth.searchParams.get('redirect_uri')!); callback.search = new URLSearchParams({ code: 'TEST_CODE', state: auth.searchParams.get('state')! }).toString()
  const result = fetch(callback)
  await enteredPromise; await client.disconnect()
  finish(Response.json({ access_token: 'LATE_ACCESS', refresh_token: 'LATE_REFRESH', scope: GMAIL_SCOPE }))
  expect((await result).status).toBe(400)
  expect(revoked).toBe(true)
  expect(existsSync(join(dir, 'token.local'))).toBe(false)
  expect(client.status().connected).toBe(false)
})
it('does not call a corrupt stored token connected and does not replace credentials silently', () => {
  const { client, dir } = seed(async () => { throw Error('Network must not run') })
  expect(() => client.configure({ installed: { client_id: 'new.apps.googleusercontent.com' } })).toThrow('해제')
  expect(JSON.parse(readFileSync(join(dir, 'client.json'), 'utf8')).client_id).toBe('test.apps.googleusercontent.com')
  writeFileSync(join(dir, 'token.local'), 'broken')
  expect(client.status()).toMatchObject({ connected: false, needsLogin: true })
})

it('uses a publisher client without user JSON and leaves no authorization claim when registration is absent', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'yogurt-gmail-publisher-'));dirs.push(dir)
  const absent=new GmailConnector(dir,testCodec)
  expect(absent.status()).toMatchObject({configured:false,connected:false,method:'oauth'})
  let opened='';await expect(absent.connect(async url=>{opened=url})).rejects.toThrow('Google 로그인 앱 등록');expect(opened).toBe('')
  const configured=new GmailConnector(dir,testCodec,fetch,{client_id:'publisher.apps.googleusercontent.com'})
  expect(configured.status()).toMatchObject({configured:true,clientSource:'publisher'})
  await configured.connect(async url=>{opened=url})
  expect(new URL(opened).searchParams.get('client_id')).toBe('publisher.apps.googleusercontent.com')
  expect(existsSync(join(dir,'client.json'))).toBe(false)
  await configured.shutdown();expect(configured.status().connecting).toBe(false)
})
