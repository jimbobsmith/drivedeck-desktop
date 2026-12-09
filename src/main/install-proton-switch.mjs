import { app, BrowserWindow, ipcMain, net, session } from 'electron'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { ProtonSwitch, transportFor } from './proton-switch.mjs'
import { resetYoutubeIdentity } from './youtube-identity.mjs'
import { fileStore, IdentityLog, shortHash } from './youtube-identity-log.mjs'
import { clearPoTokenSession } from './poTokenGenerator.js'

const NETWORK_CHECK_URL = 'https://www.youtube.com/generate_204'
const NETWORK_CHECK_MS = 20000

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function broadcast (channel, payload) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}

// Sockets and DNS answers from before the switch belong to the old tunnel.
// Drop them, forget the YouTube identity the old address built up (cookies,
// cached pages, the proof-of-origin session) so the new address starts clean,
// then wait until YouTube answers through the new one.
async function settleNetwork (log) {
  const ses = session.defaultSession
  await ses.closeAllConnections()
  await ses.clearHostResolverCache()
  try {
    const result = await resetYoutubeIdentity({
      session: ses,
      // A proof-of-origin run that hangs must not hold the switch.
      clearPoTokenSession: () => Promise.race([clearPoTokenSession(), delay(10000)])
    })
    log.record({ type: 'reset', ...result })
  } catch (error) {
    // A failed clean-up must not hold up the replay; the new address still works.
    console.error('Could not reset the YouTube identity after the switch', error)
    log.record({ type: 'reset', cookies: 0, failed: ['all'] })
  }
  // The renderer holds one long-lived session of its own (search suggestions).
  broadcast('dd-youtube-identity-reset')
  const until = Date.now() + NETWORK_CHECK_MS
  while (Date.now() < until) {
    try {
      // Each try is short: a request stuck on the old route must not hold the replay.
      const signal = AbortSignal.timeout(Math.max(1, Math.min(4000, until - Date.now())))
      const response = await net.fetch(NETWORK_CHECK_URL, { method: 'HEAD', cache: 'no-store', signal })
      if (response.status > 0) return
    } catch {}
    await delay(1000)
  }
}

// What the renderer may add to the history. The raw visitor id is hashed
// here and never stored.
function fromRenderer (input) {
  if (!input || !['block', 'play', 'token'].includes(input.type)) return null
  return {
    type: input.type,
    kind: input.kind,
    action: input.action,
    message: input.message,
    videoId: input.videoId,
    ip: input.ip,
    visitor: shortHash(input.visitorData),
    poToken: input.poToken,
    poTokenMs: input.poTokenMs,
    ms: input.ms
  }
}

export function installProtonSwitch (allowed) {
  const log = new IdentityLog({
    store: fileStore(join(app.getPath('userData'), 'dd-youtube-identity-history.json'), fs),
    onChange: () => broadcast('dd-identity-log-changed')
  })
  const controller = new ProtonSwitch(transportFor(), {
    afterSwitch: () => settleNetwork(log),
    onChange: state => {
      broadcast('dd-proton-switch-state', state)
      if (state.code === 'ready' && state.connected === true && state.server) log.observeServer(state.server)
    },
    onFinished: (state, { automatic, ms }) => log.record({
      type: 'switch',
      result: state.code,
      automatic,
      server: state.server,
      message: state.message,
      ms
    })
  })
  const fromApp = event => event.senderFrame === event.sender.mainFrame && allowed(event.senderFrame?.url ?? '')
  ipcMain.handle('dd-proton-switch', async (event, action, options) => {
    if (!fromApp(event)) return { code: 'unauthorized' }
    if (action === 'status') return controller.status()
    if (action === 'switch') return controller.quickSwitch({ automatic: options?.automatic === true })
    return { code: 'invalid_action' }
  })
  ipcMain.handle('dd-identity-log', async (event, action, input) => {
    if (!fromApp(event)) return { code: 'unauthorized' }
    if (action === 'view') return log.view()
    if (action === 'clear') return log.clear().then(() => ({ code: 'cleared' }))
    if (action === 'record') {
      const entry = fromRenderer(input)
      if (!entry) return { code: 'invalid_event' }
      await log.record(entry)
      return { code: 'recorded' }
    }
    return { code: 'invalid_action' }
  })
  return controller
}
