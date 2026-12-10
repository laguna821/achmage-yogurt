// Prepare offline runtimes for this build host. Never include credentials or a user profile.
import {createHash} from 'node:crypto'
import {prepareNano} from './prepare-nano.mjs'
import {chmodSync,copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import { prepareBundledNode } from './prepare-bundled-node.mjs'
import { macArmFfprobe, runtimeToolAssets } from './runtime-tool-assets.mjs'
const require=createRequire(import.meta.url),root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),tools=join(root,'resources/tools'),staging=join(root,'.tool-staging')
mkdirSync(tools,{recursive:true});mkdirSync(staging,{recursive:true})
const win=process.platform==='win32',suffix=win?'.exe':'',records=[]
const digest=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
const copy=(src,name,source)=>{if(!existsSync(src))throw new Error('Missing runtime: '+src);const dest=join(tools,name+suffix);copyFileSync(src,dest);if(!win)chmodSync(dest,0o755);records.push({name,source,sha256:digest(dest)});return dest}
async function get(url){const r=await fetch(url,{headers:{'User-Agent':'Achmage-Yogurt-build'}});if(!r.ok)throw new Error(`${r.status} ${url}`);return r}
async function download(url,file,sha){
  if(existsSync(file)&&digest(file)===sha)return
  const b=Buffer.from(await(await get(url)).arrayBuffer());if(createHash('sha256').update(b).digest('hex')!==sha)throw new Error('Checksum mismatch: '+url);writeFileSync(file,b)
}
const run=(bin,args,opts={})=>execFileSync(bin,args,{stdio:'inherit',...opts})
const nodeRecord=await prepareBundledNode(root)
if(process.argv.includes('--node-only')){
  const manifestFile=join(tools,'manifest.json')
  const manifest=JSON.parse(readFileSync(manifestFile,'utf8'))
  if(manifest.platform!==process.platform||manifest.arch!==process.arch)throw new Error('Runtime manifest does not match this host')
  manifest.records=[...manifest.records.filter(r=>r.name!=='node'),nodeRecord]
  writeFileSync(manifestFile,JSON.stringify(manifest,null,2)+'\n')
  console.log('Updated '+nodeRecord.source)
  process.exit(0)
}
const ff=require('ffmpeg-static')
if(!existsSync(ff))run(process.execPath,[join(dirname(require.resolve('ffmpeg-static')),'install.js')])
copy(ff,'ffmpeg','ffmpeg-static '+require('ffmpeg-static/package.json').version)
if (process.platform === 'darwin' && process.arch === 'arm64') {
  const ffprobe = join(staging, macArmFfprobe.name)
  await download(macArmFfprobe.url, ffprobe, macArmFfprobe.sha256)
  copy(ffprobe, 'ffprobe', macArmFfprobe.url)
} else {
  copy(require('ffprobe-static').path,'ffprobe','ffprobe-static '+require('ffprobe-static/package.json').version)
}
records.push(nodeRecord)
const { yt, python } = runtimeToolAssets(process.platform, process.arch)
const ytFile = join(staging, yt.name)
await download(yt.url, ytFile, yt.sha256)
copy(ytFile, 'yt-dlp', yt.url)
// The owner-authored transcript skill runs unchanged with a bundled CPython.
await download(python.url, join(staging, python.name), python.sha256)
const pythonDir = join(root, 'resources/python')
const pythonStamp = '.yogurt-archive-sha256'
const executableName = win ? 'python.exe' : 'bin/python3'
const stamp = join(pythonDir, pythonStamp)
if (!existsSync(join(pythonDir, executableName)) || !existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== python.sha256) {
  // Git Bash's GNU tar treats the drive letter in an absolute archive path as a remote host.
  const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  const temp = mkdtempSync(join(staging, 'python-'))
  const fresh = join(temp, 'python'), previous = join(temp, 'previous')
  try {
    run(tar, ['-xzf', python.name, '-C', temp], { cwd: staging })
    run(join(fresh, executableName), ['--version'])
    writeFileSync(join(fresh, pythonStamp), python.sha256 + '\n')
    if (existsSync(pythonDir)) renameSync(pythonDir, previous)
    try { renameSync(fresh, pythonDir) }
    catch (error) {
      if (existsSync(previous)) renameSync(previous, pythonDir)
      throw error
    }
  } finally {
    if (existsSync(pythonDir) || !existsSync(previous)) rmSync(temp, { recursive: true, force: true })
  }
}
records.push({name:'python',source:python.url,sha256:python.sha256})
// Install the pinned CPU acoustic helper into this target's bundled runtime.
const bundledPython=join(root,'resources/python',win?'python.exe':'bin/python3')
run(bundledPython,[join(root,'scripts/prepare-audio.py'),'--python',bundledPython])
// Ship the official native Codex client; it owns login and its credentials on each machine.
const prefix=join(staging,'codex')
if(!existsSync(join(prefix,'node_modules/@openai/codex'))){run(win?'npm.cmd':'npm',['install','--prefix',prefix,'--no-audit','--no-fund','@openai/codex@0.171.0'],{shell:win})}
const packageDir=readdirSync(join(prefix,'node_modules/@openai')).find(n=>n.startsWith('codex-'))
if(!packageDir)throw new Error('Codex platform package was not installed')
const vendor=join(prefix,'node_modules/@openai',packageDir,'vendor'),target=readdirSync(vendor).find(n=>!n.startsWith('.')),bin=join(vendor,target,'bin')
cpSync(bin,tools,{recursive:true});records.push({name:'codex',source:'@openai/'+packageDir+' 0.171.0',sha256:digest(join(tools,'codex'+suffix))})
// PDF worker stays outside asar and is loaded only when extracting a PDF.
mkdirSync(join(root,'resources/pdf'),{recursive:true});copyFileSync(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),join(root,'resources/pdf/pdf.worker.mjs'))
const license=join(root,'resources/licenses/runtime-tools');mkdirSync(license,{recursive:true})
for(const name of ['ffmpeg-static','ffprobe-static','mammoth','mailparser','pdfjs-dist'])for(const file of ['LICENSE','LICENSE.txt','LICENSE.md']){const p=join(dirname(require.resolve(name+'/package.json')),file);if(existsSync(p))copyFileSync(p,join(license,name+'-'+file))}
for(const [src,name]of [[ff+'.LICENSE','FFMPEG-BINARY-LICENSE'],[ff+'.README','FFMPEG-BUILD-README']])if(existsSync(src))copyFileSync(src,join(license,name))
for(const [url,name]of [['https://raw.githubusercontent.com/openai/codex/rust-v0.171.0/LICENSE','CODEX-LICENSE'],['https://raw.githubusercontent.com/yt-dlp/yt-dlp/'+yt.tag+'/LICENSE','YT-DLP-LICENSE']])writeFileSync(join(license,name),await(await get(url)).text())
writeFileSync(join(license,'NOTICE.txt'),'Runtime notices: yt-dlp (Unlicense, bundled dependencies retain their licenses); Node.js (MIT and bundled notices); CPython standalone (Python license and bundled notices); Codex (Apache-2.0); FFmpeg binary licensing follows ffmpeg-static build (GPL components may apply). Source versions and SHA256 are in tools/manifest.json.\n')
writeFileSync(join(tools,'manifest.json'),JSON.stringify({platform:process.platform,arch:process.arch,preparedAt:new Date().toISOString(),records},null,2)+'\n')
await prepareNano(process.platform, process.arch, join(root, 'resources'), join(staging, 'nano'))
console.log('Prepared runtime tools for '+process.platform+'/'+process.arch)
