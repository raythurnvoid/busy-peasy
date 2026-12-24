import { app, BrowserWindow } from 'electron'

// The hidden window of the keyboard tests, with its own profile folder. Not the app's main process: it opens no
// account, no tray and no agent server. window.ts sends it DevTools commands (real keys, mouse, theme).
app.setPath('userData', process.argv.at(-1))
process.on('disconnect', () => app.exit())

app.whenReady().then(async () => {
  const { webContents } = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  // Without a page, the debugger never answers.
  await webContents.loadURL('about:blank')
  webContents.debugger.attach()
  process.on('message', ({ id, method, params }) =>
    webContents.debugger.sendCommand(method, params).then(
      (result) => process.send({ id, result }),
      (e) => process.send({ id, error: String(e) })
    )
  )
  process.send('ready')
})
