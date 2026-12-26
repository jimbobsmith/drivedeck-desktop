import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dbusTransport, parseBusctlReply, parseGdbusReply, parseStatusReply, parseSwitchReply,
  pipeTransport, ProtonSwitch, SwitchBudget, transportFor, unsupportedTransport, waitForPlaybackNetwork
} from '../../src/main/proton-switch.mjs'
import { blockFromPlayability, blockWithoutWatchPage, decide, streamFailureKind } from '../../src/renderer/helpers/proton-block.mjs'
import { startProtonMock } from './proton-mock.mjs'

let counter = 0
function socketPath () {
  if (process.platform === 'win32') return `\\\\.\\pipe\\dd-proton-mock-test-${process.pid}-${counter++}`
  const dir = mkdtempSync(join(tmpdir(), 'dd-proton-'))
  return join(dir, 'control.sock')
}

async function withMock (options, work) {
  const mock = await startProtonMock({ path: socketPath(), delayMs: 20, ...options })
  try {
    return await work(mock)
  } finally {
    await mock.close()
    if (process.platform !== 'win32') rmSync(mock.path, { force: true })
  }
}

test('the pipe status reads the connection state from the reply the client sends with automation off', async () => {
  await withMock({}, async mock => {
    const found = await pipeTransport(mock.path).status()
    assert.deepEqual(found, { available: true, connected: true, server: 'CA#101', country: 'CA' })
    assert.deepEqual(mock.requests, ['{"command":"status"}'])
  })
})

test('a pipe nobody serves means the Proton app is not running', async () => {
  const found = await pipeTransport(socketPath()).status()
  assert.equal(found.available, false)
  const controller = new ProtonSwitch(pipeTransport(socketPath()))
  assert.equal((await controller.status()).code, 'unavailable')
  assert.equal((await controller.quickSwitch()).code, 'unavailable')
})

test('a switch reports switching, then network, then switched with the new server', async () => {
  await withMock({}, async mock => {
    const seen = []
    let settled = 0
    const controller = new ProtonSwitch(pipeTransport(mock.path), {
      afterSwitch: async () => { settled++; return true },
      onChange: state => seen.push([state.code, state.step ?? '', state.server ?? ''])
    })
    const result = await controller.quickSwitch()
    assert.equal(result.code, 'switched')
    assert.equal(result.server, 'CA#202')
    assert.equal(result.networkReady, true)
    assert.equal(settled, 1)
    assert.deepEqual(seen, [['switching', 'tunnel', ''], ['switching', 'network', 'CA#202'], ['switched', '', 'CA#202']])
    assert.deepEqual(mock.requests, ['QuickSwitch'])
  })
})

test('the history hears each switch once, with how the first caller asked', async () => {
  await withMock({ delayMs: 50 }, async mock => {
    const finished = []
    const controller = new ProtonSwitch(pipeTransport(mock.path), {
      onFinished: (state, info) => { finished.push([state.code, state.server, info.automatic, info.ms >= 0]) }
    })
    await Promise.all([controller.quickSwitch({ automatic: true, videoId: 'one', revision: 0 }), controller.quickSwitch()])
    assert.deepEqual(finished, [['switched', 'CA#202', true, true]])
    // A failing history must not change the switch's answer.
    const failing = new ProtonSwitch(pipeTransport(mock.path), { onFinished: () => { throw new Error('disk full') } })
    assert.equal((await failing.quickSwitch()).code, 'switched')
  })
})

test('two windows asking at once share one switch', async () => {
  await withMock({ delayMs: 100 }, async mock => {
    const controller = new ProtonSwitch(pipeTransport(mock.path))
    const [a, b] = await Promise.all([controller.quickSwitch(), controller.quickSwitch()])
    assert.equal(mock.switches, 1)
    assert.equal(a.server, b.server)
    // A status read during a switch does not touch the pipe or hide the switch.
    const running = controller.quickSwitch()
    assert.equal((await controller.status()).code, 'switching')
    await running
    assert.equal(mock.switches, 2)
  })
})

test('the client\'s refusals come back as failed with its own words', async () => {
  for (const [scenario, words] of [
    ['fail', 'The previous tunnel stayed up.'],
    ['no-favorites', 'No favorites are saved yet.'],
    ['one-favorite', 'No alternate favorite target is available.']
  ]) {
    await withMock({ scenario }, async mock => {
      const result = await new ProtonSwitch(pipeTransport(mock.path)).quickSwitch()
      assert.equal(result.code, 'failed', scenario)
      assert.match(result.message, new RegExp(words.replace(/[.]/g, '\\.')), scenario)
    })
  }
})

test('a switch that never answers is reported as no answer, not as a failure', async () => {
  await withMock({ scenario: 'never' }, async mock => {
    const result = await new ProtonSwitch(pipeTransport(mock.path, { switchTimeoutMs: 200 })).quickSwitch()
    assert.equal(result.code, 'no-answer')
  })
})

test('after a failed switch the next one can still succeed', async () => {
  await withMock({ scenario: 'flaky' }, async mock => {
    const controller = new ProtonSwitch(pipeTransport(mock.path))
    assert.equal((await controller.quickSwitch()).code, 'failed')
    assert.equal((await controller.quickSwitch()).code, 'switched')
  })
})

test('replies are read strictly', () => {
  assert.deepEqual(parseSwitchReply('{"switched":true,"server":"CA#1","message":"up"}'), { switched: true, server: 'CA#1', message: 'up' })
  assert.throws(() => parseSwitchReply(''), { code: 'EBADREPLY' })
  assert.throws(() => parseSwitchReply('{"ok":true}'), { code: 'EBADREPLY' })
  assert.deepEqual(parseStatusReply('not json'), { connected: null, server: '' })
  assert.deepEqual(parseBusctlReply('{"type":"a{sv}","data":[{"switched":{"type":"b","data":true},"server":{"type":"s","data":"CH#4"},"message":{"type":"s","data":"Quick switch finished. The new tunnel is up."}}]}'),
    { switched: true, server: 'CH#4', message: 'Quick switch finished. The new tunnel is up.' })
  assert.deepEqual(parseGdbusReply("({'switched': <false>, 'server': <''>, 'message': <\"Favorite 'x' was not found.\">},)\n"),
    { switched: false, server: '', message: "Favorite 'x' was not found." })
  assert.deepEqual(parseGdbusReply("({'message': <'Quick switch finished. The new tunnel is up.'>, 'server': <'CA#9'>, 'switched': <true>},)"),
    { switched: true, server: 'CA#9', message: 'Quick switch finished. The new tunnel is up.' })
})

function fakeExecFile (answers) {
  const calls = []
  const execFile = (file, args, options, done) => {
    calls.push([file, ...args])
    const answer = answers(file, args)
    setImmediate(() => answer.error ? done(answer.error, '', answer.stderr ?? '') : done(null, answer.stdout, ''))
  }
  return { execFile, calls }
}

test('Linux uses busctl, and gdbus when busctl is missing', async () => {
  const missing = Object.assign(new Error('spawn busctl ENOENT'), { code: 'ENOENT' })
  const { execFile, calls } = fakeExecFile((file, args) => {
    if (file === 'busctl') return { error: missing }
    if (args.includes('org.freedesktop.DBus.NameHasOwner')) return { stdout: '(true,)\n' }
    return { stdout: "({'switched': <true>, 'server': <'CA#7'>, 'message': <'Quick switch finished. The new tunnel is up.'>},)\n" }
  })
  const transport = dbusTransport(execFile)
  assert.deepEqual(await transport.status(), { available: true, connected: null, server: '' })
  assert.deepEqual(await transport.quickSwitch(), { switched: true, server: 'CA#7', message: 'Quick switch finished. The new tunnel is up.' })
  const call = calls.find(item => item[0] === 'gdbus' && item.includes('com.jimbobsmith.ProtonApi.QuickSwitch'))
  assert.ok(call, 'gdbus called QuickSwitch')
  assert.ok(call.includes('600'), 'with a ten minute timeout')
})

test('Linux reports a missing bus name as not running', async () => {
  const { execFile } = fakeExecFile((file, args) => {
    if (args.includes('NameHasOwner')) return { stdout: '{"type":"b","data":[false]}' }
    return { error: Object.assign(new Error('exit 1'), { code: 1 }), stderr: 'Call failed: The name com.jimbobsmith.ProtonApi was not provided by any .service files' }
  })
  const controller = new ProtonSwitch(dbusTransport(execFile))
  assert.equal((await controller.status()).code, 'unavailable')
  assert.equal((await controller.quickSwitch()).code, 'unavailable')
})

test('the transport follows the system, and DD_PROTON_CONTROL points at a mock', async () => {
  assert.equal(transportFor({ platform: 'win32', env: {} }).kind, 'pipe')
  assert.equal(transportFor({ platform: 'linux', env: {} }).kind, 'dbus')
  assert.equal(transportFor({ platform: 'darwin', env: {} }).kind, 'none')
  assert.equal(transportFor({ platform: 'linux', env: { DD_PROTON_CONTROL: 'pipe:/tmp/x.sock' } }).kind, 'pipe')
  const controller = new ProtonSwitch(unsupportedTransport())
  assert.equal(controller.state.code, 'unsupported')
  assert.equal((await controller.status()).code, 'unsupported')
})

test('only the bot check counts as a block in the video information', () => {
  assert.equal(blockFromPlayability({ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' }), 'ip-block')
  assert.equal(blockFromPlayability({ status: 'UNPLAYABLE', reason: 'Please sign in' }), null)
  // The plain apostrophe is not YouTube's text.
  assert.equal(blockFromPlayability({ status: 'LOGIN_REQUIRED', reason: "Sign in to confirm you're not a bot" }), null)
  assert.equal(blockFromPlayability({ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' }), null)
  assert.equal(blockFromPlayability({ status: 'OK' }), null)
})

test('a full captcha page counts as a block before the watch page is read', () => {
  const bot = { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' }
  assert.equal(blockWithoutWatchPage({ playability_status: bot }), 'ip-block')
  assert.equal(blockWithoutWatchPage({ playability_status: bot, primary_info: null }), 'ip-block')
  // With a watch page the usual later check handles it, after the page is shown.
  assert.equal(blockWithoutWatchPage({ playability_status: bot, primary_info: { title: {} } }), null)
  // A missing watch page alone is not a block (private, members-only, age check).
  assert.equal(blockWithoutWatchPage({ playability_status: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' } }), null)
  assert.equal(blockWithoutWatchPage({ playability_status: { status: 'OK' } }), null)
  assert.equal(blockWithoutWatchPage(null), null)
})

test('stream errors count only for streams this computer fetched itself', () => {
  assert.equal(streamFailureKind({ httpStatus: 429, expired: false, streamsFromThisComputer: true }), 'rate-limit')
  assert.equal(streamFailureKind({ httpStatus: 403, expired: false, streamsFromThisComputer: true }), 'stream-403')
  assert.equal(streamFailureKind({ httpStatus: 403, expired: true, streamsFromThisComputer: true }), null)
  assert.equal(streamFailureKind({ httpStatus: 429, expired: false, streamsFromThisComputer: false }), null)
  assert.equal(streamFailureKind({ httpStatus: 404, expired: false, streamsFromThisComputer: true }), null)
})

test('one automatic request per video, four in total across windows in fifteen minutes', () => {
  let now = 0
  const budget = new SwitchBudget({ now: () => now })
  assert.deepEqual(budget.check('a'), { ok: true })
  budget.record('a')
  assert.deepEqual(budget.check('a'), { ok: false, reason: 'video', count: 1 })
  for (const video of ['b', 'c', 'd']) {
    assert.deepEqual(budget.check(video), { ok: true })
    budget.record(video)
  }
  assert.deepEqual(budget.check('e'), { ok: false, reason: 'app', count: 4 })
  now += 15 * 60 * 1000 + 1
  assert.deepEqual(budget.check('a'), { ok: true })
})

test('the setting decides between switching, joining, asking and nothing', () => {
  assert.equal(decide({ mode: 'automatic', protonCode: 'ready' }), 'switch')
  assert.equal(decide({ mode: 'ask', protonCode: 'ready' }), 'ask')
  assert.equal(decide({ mode: 'off', protonCode: 'ready' }), 'none')
  assert.equal(decide({ mode: 'automatic', protonCode: 'unavailable' }), 'unavailable')
  assert.equal(decide({ mode: 'ask', protonCode: 'busy' }), 'busy')
  assert.equal(decide({ mode: 'automatic', protonCode: 'unsupported' }), 'none')
  assert.equal(decide({ mode: 'ask', protonCode: 'switching' }), 'join')
  assert.equal(decide({ mode: 'automatic', protonCode: 'switching' }), 'join')
  assert.equal(decide({ mode: 'off', protonCode: 'switching' }), 'none')
  assert.equal(decide({ mode: 'automatic', protonCode: 'switched' }), 'busy')
})

test('concurrent windows share one switch and stale requests cannot start the next', async () => {
  await withMock({}, async mock => {
    const controller = new ProtonSwitch(pipeTransport(mock.path))
    const { revision } = await controller.status()
    const first = controller.quickSwitch({ automatic: true, videoId: 'one', revision })
    const join = controller.quickSwitch({ joinOnly: true })
    const duplicate = controller.quickSwitch({ automatic: true, videoId: 'two', revision })
    assert.deepEqual(await join, await first)
    assert.deepEqual(await duplicate, await first)
    assert.equal((await controller.quickSwitch({ joinOnly: true })).code, 'busy')
    assert.equal((await controller.quickSwitch({ automatic: true, videoId: 'two', revision })).code, 'busy')
    const latest = await controller.status()
    assert.equal((await controller.quickSwitch({ automatic: true, videoId: 'one', revision: latest.revision })).code, 'paused-video')
    assert.equal(mock.switches, 1)
    assert.equal((await controller.quickSwitch({ automatic: true, videoId: 'two', revision: latest.revision })).code, 'switched')
    assert.equal((await controller.quickSwitch()).code, 'switched')
    assert.equal(mock.switches, 3)
  })
})

test('a stale status cannot authorize a new automatic switch', async () => {
  const pending = Promise.withResolvers()
  const controller = new ProtonSwitch({
    status: () => pending.promise,
    quickSwitch: async () => ({ switched: true })
  })
  const status = controller.status()
  await controller.quickSwitch()
  pending.resolve({ available: true })
  assert.equal((await status).code, 'busy')
})

test('only a direct 204 establishes reachability and an HTTP refusal is never retried', async () => {
  for (const status of [200, 204, 302, 403, 429, 503]) {
    let requests = 0
    const ready = await waitForPlaybackNetwork(async (url, options) => {
      requests++
      assert.equal(url, 'https://www.youtube.com/generate_204')
      assert.equal(options.method, 'HEAD')
      assert.equal(options.redirect, 'manual')
      return { status }
    })
    assert.equal(ready, status === 204)
    assert.equal(requests, 1)
  }
  assert.equal(await waitForPlaybackNetwork(async () => ({ status: 204, redirected: true })), false)
})

test('transport errors only retry for 20 seconds, and a late 204 is ignored', async () => {
  let time = 0
  const timer = { now: () => time, sleep: async ms => { time += ms } }
  const offline = () => { throw new Error('offline') }
  assert.equal(await waitForPlaybackNetwork(() => time < 2000 ? offline() : { status: 204 }, timer), true)
  assert.equal(time, 2000)
  assert.equal(await waitForPlaybackNetwork(offline, timer), false)
  assert.equal(time, 22000)
  assert.equal(await waitForPlaybackNetwork(async () => {
    time += 21000
    return { status: 204 }
  }, timer), false)
})

test('a tunnel can switch even though the network check fails', async () => {
  for (const afterSwitch of [async () => false, async () => { throw new Error('offline') }]) {
    const controller = new ProtonSwitch({ quickSwitch: async () => ({ switched: true }) }, { afterSwitch })
    const result = await controller.quickSwitch()
    assert.equal(result.code, 'switched')
    assert.equal(result.networkReady, false)
  }
})

// Use the real Watch methods and router. Replace UI components, provider
// modules and playback with local doubles so this test cannot use a real VPN.
async function watchMethods () {
  const stub = [
    'export default { util: { Error: { Code: { BAD_HTTP_STATUS: 1001 } } } }',
    'export const throttle = fn => fn, showToast = () => {}',
    'export const getLocalVideoInfo = () => window.localInfo',
    'export let Utils, YTNodes, calculateColorLuminance, buildChaptersVttFile, buildVTTFileLocally',
    'export let copyToClipboard, extractNumberFromString, formatDurationAsTimestamp, formatNumber',
    'export let formatSubscriberCount, getLocalesWithFallback, mapLocalLegacyFormat, parseLocalSubscriberCount',
    'export let parseLocalTextRuns, parseLocalWatchNextVideo, convertInvidiousToLocalFormat',
    'export let generateInvidiousDashManifestLocally, getProxyUrl, invidiousGetVideoInformation',
    'export let mapInvidiousLegacyFormat, youtubeImageUrlToInvidious, sortCaptions, MANIFEST_TYPE_SABR, useI18n'
  ].join('\n')
  const hooks = registerHooks({
    resolve (specifier, context, next) {
      if (!context.parentURL?.endsWith('/src/renderer/views/Watch/Watch.js') ||
          ['vue', 'vuex', 'vue-router'].includes(specifier) ||
          specifier.endsWith('proton-block.mjs')) return next(specifier, context)
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
    }
  })
  try {
    return (await import('../../src/renderer/views/Watch/Watch.js')).default.methods
  } finally {
    hooks.deregister()
  }
}

const methods = await watchMethods()

function mockWatch (t, protonSwitch) {
  const oldWindow = globalThis.window
  const electron = process.env.IS_ELECTRON
  process.env.IS_ELECTRON = 'true'
  globalThis.window = { ftElectron: { protonSwitch } }
  t.after(() => {
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
    if (electron === undefined) delete process.env.IS_ELECTRON
    else process.env.IS_ELECTRON = electron
  })
  return {
    ...methods,
    videoId: 'one',
    protonSwitchRun: 0,
    protonSwitchMode: 'automatic',
    protonSwitch: null,
    getTimestamp: () => 42,
    handleWatchProgressAutoSaveWhenProgressEnabled: () => {},
    recordIdentityEvent: () => assert.fail('Unexpected identity event'),
    t: key => key
  }
}

test('Watch keeps direct 403/429 errors local with one manual retry and no switch', async t => {
  const calls = []
  const watch = mockWatch(t, action => calls.push(action))
  const retries = []
  watch.replayAt = time => retries.push(time)
  for (const [status, phase] of [[403, 'stream-403'], [429, 'rate-limit']]) {
    watch.protonSwitch = null
    watch.handlePlayerError({ code: 1001, data: [null, status] })
    assert.deepEqual(watch.protonSwitch, { phase, resumeAt: 42 })
    await watch.onSabrReloadRequested()
    assert.deepEqual(retries, [])
    watch.onProtonSwitchReload()
    assert.deepEqual(retries.splice(0), [42])
  }
  watch.protonSwitch = null
  watch.protonSwitchMode = 'off'
  watch.handlePlayerError({ code: 1001, data: [null, 403] })
  assert.equal(watch.protonSwitch, null)
  assert.deepEqual(calls, [])
})

test('Watch ignores duplicate failures and does not reload on failed readiness', async t => {
  const calls = []
  const pending = Promise.withResolvers()
  const watch = mockWatch(t, action => {
    calls.push(action)
    return action === 'status' ? { code: 'ready', revision: 0 } : pending.promise
  })
  const retries = []
  watch.replayAt = time => retries.push(time)
  await Promise.all([watch.handleYoutubeBlock('ip-block', 42), watch.handleYoutubeBlock('ip-block', 0)])
  await watch.startProtonSwitch()
  assert.deepEqual(calls, ['status', 'switch'])
  pending.resolve({ code: 'switched', networkReady: false })
  await pending.promise
  assert.equal(watch.protonSwitch.phase, 'network-unready')
  assert.deepEqual(retries, [])
  watch.onProtonSwitchReload()
  assert.deepEqual(retries, [42])
})

test('Watch discards stale provider and switch replies after navigation', async t => {
  const calls = []
  const pending = Promise.withResolvers()
  const watch = mockWatch(t, action => {
    calls.push(action)
    return action === 'status' ? { code: 'ready', revision: 0 } : pending.promise
  })
  watch.replayAt = () => assert.fail('Unexpected replay')
  const local = Promise.withResolvers()
  globalThis.window.localInfo = local.promise
  const reading = watch.getVideoInformationLocal()
  watch.protonSwitchRun++
  local.resolve({ info: { playability_status: { status: 'UNPLAYABLE' } } })
  await reading
  assert.equal(watch.identityInfo, undefined)
  assert.deepEqual(calls, [])
  await watch.handleYoutubeBlock('ip-block', 42)
  watch.protonSwitchRun++
  watch.protonSwitch = null
  pending.resolve({ code: 'switched', networkReady: true })
  await pending.promise
  assert.equal(watch.protonSwitch, null)
  assert.deepEqual(calls, ['status', 'switch'])
})

test('Watch reloads once for changed and duplicate timestamps and keeps the playlist', async t => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/watch/:id', component: {} }]
  })
  await router.push('/watch/one?playlistId=abc')
  const watch = mockWatch(t)
  watch.$router = router
  let reloads = 0
  watch.reloadView = async () => { reloads++ }
  router.afterEach((to, from, failure) => {
    if (!failure) watch.reloadView()
  })
  watch.$route = router.currentRoute.value
  await Promise.all([watch.onSabrReloadRequested(), watch.onSabrReloadRequested()])
  assert.equal(reloads, 1)
  assert.equal(router.currentRoute.value.query.oneTimeTimestamp, '42')
  assert.equal(router.currentRoute.value.query.playlistId, 'abc')
  watch.$route = router.currentRoute.value
  await watch.onManualReloadRequested()
  assert.equal(reloads, 2)
  router.beforeEach(() => false)
  await watch.replayAt(84)
  assert.equal(reloads, 2)
})
