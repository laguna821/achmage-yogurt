import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { loadSettings, updateSettings } from '../settings'
import type { IphoneInbox } from './inbox'
import { startIphoneSetupPage } from './setupPage'

export function hookIphoneInbox(inbox: IphoneInbox, options: {
  root: string
  settingsFile: string
  window: () => BrowserWindow | undefined
  setupAssets: string
}) {
  const { settingsFile } = options
  let setup: Awaited<ReturnType<typeof startIphoneSetupPage>> | undefined
  let starting: ReturnType<typeof startIphoneSetupPage> | undefined
  const configure = () => {
    const saved = loadSettings(settingsFile).iphoneInbox
    const folder = typeof saved?.folder === 'string' && isAbsolute(saved.folder) ? saved.folder : null
    inbox.configure(folder, saved?.autoOrganize === true)
  }
  configure()
  void inbox.scan()
  const timer = setInterval(() => { void inbox.scan() }, 5000)
  timer.unref()
  app.on('will-quit', () => {
    clearInterval(timer)
    inbox.close()
    setup?.close()
    if (starting) void starting.then(page => page.close(), () => {})
  })

  ipcMain.handle('iphone-inbox:state', () => inbox.state)
  ipcMain.handle('iphone-inbox:choose-folder', async () => {
    const home = app.getPath('home')
    const dropbox = join(home, 'Dropbox')
    const input: Electron.OpenDialogOptions = {
      title: '아이폰에서 보낸 녹음을 받을 폴더 선택',
      defaultPath: inbox.state.folder ?? (existsSync(dropbox) ? dropbox : home),
      properties: ['openDirectory', 'createDirectory'],
    }
    const window = options.window()
    const picked = window ? await dialog.showOpenDialog(window, input) : await dialog.showOpenDialog(input)
    if (picked.canceled || !picked.filePaths[0]) return false
    const folder = await realpath(picked.filePaths[0])
    const toRoot = relative(folder, options.root)
    const fromRoot = relative(options.root, folder)
    if (![toRoot, fromRoot].every(path => isAbsolute(path) || path === '..' || path.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')))) {
      throw new Error('Yogurt 데이터 폴더 바깥에 있는 전용 녹음 폴더를 선택하세요.')
    }
    const saved = loadSettings(settingsFile).iphoneInbox
    updateSettings(settingsFile, { iphoneInbox: { folder, autoOrganize: saved?.folder === folder && saved.autoOrganize === true } })
    configure()
    void inbox.scan()
    return true
  })
  ipcMain.handle('iphone-inbox:disconnect', () => {
    updateSettings(settingsFile, { iphoneInbox: undefined })
    configure()
  })
  ipcMain.handle('iphone-inbox:auto-organize', (_e, on: unknown) => {
    const saved = loadSettings(settingsFile).iphoneInbox
    if (saved?.folder) updateSettings(settingsFile, { iphoneInbox: { ...saved, autoOrganize: on === true } })
    configure()
  })
  ipcMain.handle('iphone-inbox:scan', () => inbox.scan(true))
  ipcMain.handle('iphone-inbox:process', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('녹음을 선택하세요.')
    return inbox.process(id)
  })
  ipcMain.handle('iphone-inbox:setup-link', async () => {
    if (setup && setup.link.expiresAt > Date.now()) return setup.link
    starting ??= startIphoneSetupPage(options.setupAssets)
    try {
      setup = await starting
      return setup.link
    } finally {
      starting = undefined
    }
  })
}
