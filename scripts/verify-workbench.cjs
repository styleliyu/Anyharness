// Test-only Electron entry. No capture or shutdown hook is bundled with the app.
const { app, dialog } = require('electron')
const { existsSync, renameSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

const scratch = dirname(process.env.ANYHARNESS_DESKTOP_HOME)
if (process.env.HAPI_HOME !== join(scratch, 'hub') || !process.argv.includes('--hidden')) {
    throw new Error('Expected the isolated workbench runner')
}

// Keep this hidden CI window independent of display and GPU availability.
app.disableHardwareAcceleration()
const failure = join(scratch, 'workbench-failure')
const signal = reason => {
    if (!existsSync(failure)) writeFileSync(failure, reason)
}
// A startup error must fail the hidden check without opening a blocking dialog.
dialog.showErrorBox = () => signal('startup-dialog')

app.once('browser-window-created', (_event, window) => {
    const contents = window.webContents
    contents.setBackgroundThrottling(false)
    contents.on('render-process-gone', (_event, details) => {
        const allowed = ['abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure']
        if (details.reason !== 'clean-exit') signal(allowed.includes(details.reason) ? details.reason : 'renderer-gone')
    })
    contents.on('did-fail-load', (_event, _code, _message, _url, mainFrame) => {
        if (mainFrame) signal('load-failed')
    })
    contents.once('did-finish-load', () => {
        if (contents.getURL() === 'anyharness://workbench/index.html') {
            writeFileSync(join(scratch, 'workbench-loaded'), '')
        } else signal('unexpected-page')
    })
    let next = 1
    let busy = false
    const timer = setInterval(async () => {
        if (existsSync(join(scratch, 'quit'))) {
            clearInterval(timer)
            app.quit()
            return
        }
        const stem = join(scratch, 'frame-' + next)
        if (busy || !existsSync(stem + '.request')) return
        busy = true
        try {
            // A hidden window can still hold the previous view's surface. Request
            // a composited frame before reading the current view for the fixture.
            await contents.capturePage()
            const image = await contents.capturePage(undefined, { stayHidden: true })
            if (image.isEmpty()) throw new Error('Empty screenshot')
            writeFileSync(stem + '.part', image.toPNG())
            renameSync(stem + '.part', stem + '.png')
        } catch {
            writeFileSync(stem + '.error', '')
        } finally {
            next++
            busy = false
        }
    }, 100)
    window.once('closed', () => clearInterval(timer))
})

require('../desktop/src/main/main.cjs')
