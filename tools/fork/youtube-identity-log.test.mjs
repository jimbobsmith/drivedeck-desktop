import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressKey, cleanIp, IdentityLog, sanitize, shortHash, summarize } from '../../src/main/youtube-identity-log.mjs'
import { exitIpFromStreamingData, exitIpFromUrl } from '../../src/renderer/helpers/proton-block.mjs'
import { formatDuration, historyAsText } from '../../src/renderer/helpers/identity-history.mjs'

function memoryStore (initial = null) {
  const store = { saved: initial, writes: 0 }
  store.read = async () => store.saved
  store.write = async value => { store.saved = JSON.parse(JSON.stringify(value)); store.writes++ }
  return store
}

function clock (start = 1_000_000) {
  let now = start
  const fn = () => now
  fn.advance = ms => { now += ms }
  return fn
}

test('shortHash is 8 hex digits and never the value itself', () => {
  const hash = shortHash('CgtWaXNpdG9ySWQ%3D%3D')
  assert.match(hash, /^[\da-f]{8}$/)
  assert.equal(shortHash(''), '')
  assert.equal(shortHash(undefined), '')
})

test('sanitize keeps only known fields, so no token or cookie value is stored', () => {
  const clean = sanitize({ type: 'play', at: 5, videoId: 'abc', visitor: 'deadbeef', poToken: true, token: 'SECRET', cookies: 'SID=1', visitorData: 'raw' })
  assert.deepEqual(Object.keys(clean).sort(), ['at', 'ip', 'poToken', 'poTokenMs', 'server', 'sinceSwitchMs', 'stint', 'type', 'videoId', 'visitor'].sort())
  assert.ok(!JSON.stringify(clean).includes('SECRET'))
  assert.ok(!JSON.stringify(clean).includes('raw'))
  assert.equal(sanitize({ type: 'nonsense' }), null)
  assert.equal(sanitize(null), null)
})

test('cleanIp accepts IPv4 and IPv6, rejects anything else', () => {
  assert.equal(cleanIp('203.0.113.7'), '203.0.113.7')
  assert.equal(cleanIp('2001:db8::1'), '2001:db8::1')
  assert.equal(cleanIp('evil<script>'), '')
  assert.equal(cleanIp('abcdef'), '')
})

test('exit address comes from YouTube\'s own stream URLs', () => {
  assert.equal(exitIpFromUrl('https://rr1---sn-x.googlevideo.com/videoplayback?expire=1&ip=198.51.100.4&id=o-1'), '198.51.100.4')
  assert.equal(exitIpFromUrl('https://manifest.googlevideo.com/api/manifest/hls_variant/expire/1/ip/2001%3Adb8%3A%3A2/id/x'), '2001:db8::2')
  assert.equal(exitIpFromUrl('https://example.com/?ip=not-an-ip'), '')
  assert.equal(exitIpFromUrl(undefined), '')
  assert.equal(exitIpFromStreamingData({ adaptive_formats: [{ url: 'https://x.googlevideo.com/videoplayback?ip=192.0.2.9' }] }), '192.0.2.9')
  assert.equal(exitIpFromStreamingData({ server_abr_streaming_url: 'https://x.googlevideo.com/videoplayback?ip=192.0.2.10' }), '192.0.2.10')
  assert.equal(exitIpFromStreamingData(undefined), '')
})

test('a switch starts a new address; plays and blocks are filled in with it', async () => {
  const now = clock()
  const store = memoryStore()
  const log = new IdentityLog({ store, now })
  await log.record({ type: 'play', videoId: 'v1', ip: '192.0.2.1', visitor: 'aaaaaaaa' })
  await log.record({ type: 'block', kind: 'ip-block', videoId: 'v2' })
  now.advance(60_000)
  await log.record({ type: 'switch', result: 'switched', server: 'CA#12', automatic: true, ms: 9000 })
  now.advance(5_000)
  await log.record({ type: 'reset', cookies: 3, visitorCookie: 'bbbbbbbb', failed: [] })
  now.advance(10_000)
  await log.record({ type: 'play', videoId: 'v2', ip: '192.0.2.50' })
  now.advance(3_600_000)
  await log.record({ type: 'block', kind: 'rate-limit', videoId: 'v3' })

  const view = await log.view()
  assert.equal(view.events[0].type, 'block')
  assert.equal(view.events[0].ip, '192.0.2.50', 'the block is put on the address YouTube last saw')
  assert.equal(view.events[0].server, 'CA#12')
  assert.equal(view.events[0].sinceSwitchMs, 3_615_000)
  const sw = view.events.find(e => e.type === 'switch')
  assert.equal(sw.fromIp, '192.0.2.1')
  assert.equal(sw.automatic, true)
  assert.deepEqual(view.current, { server: 'CA#12', ip: '192.0.2.50', since: 1_060_000, visitor: '', stint: 1 })

  const [newest, older] = view.addresses
  assert.equal(newest.ip, '192.0.2.50')
  assert.deepEqual(newest.servers, ['CA#12'])
  assert.equal(newest.plays, 1)
  assert.equal(newest.blocks, 1)
  assert.equal(newest.medianTimeToBlockMs, 3_615_000)
  assert.equal(newest.verdict, 'blocked')
  assert.equal(older.ip, '192.0.2.1')
  assert.equal(older.medianTimeToBlockMs, null, 'no switch before it, so no time-to-block')

  // Saved and read back.
  const again = new IdentityLog({ store, now })
  assert.equal((await again.view()).events.length, 6)
  assert.equal(store.saved.current.server, 'CA#12')
})

test('an address change without a switch forgets the server and the switch time', async () => {
  const now = clock()
  const log = new IdentityLog({ store: memoryStore(), now })
  await log.record({ type: 'switch', result: 'switched', server: 'CA#1' })
  await log.record({ type: 'play', videoId: 'a', ip: '192.0.2.1' })
  await log.record({ type: 'play', videoId: 'b', ip: '192.0.2.2' })
  const view = await log.view()
  assert.deepEqual(view.current, { server: '', ip: '192.0.2.2', since: null, visitor: '', stint: 2 })
  assert.equal(view.events[0].server, '')
})

test('a server reported by the Proton app replaces a different one', async () => {
  const log = new IdentityLog({ store: memoryStore(), now: clock() })
  await log.record({ type: 'play', videoId: 'a', ip: '192.0.2.1' })
  await log.observeServer('US#5')
  assert.deepEqual((await log.view()).current, { server: 'US#5', ip: '192.0.2.1', since: null, visitor: '', stint: 0 }, 'first server name keeps the address')
  await log.observeServer('CH#3')
  assert.deepEqual((await log.view()).current, { server: 'CH#3', ip: '', since: null, visitor: '', stint: 1 })
})

test('a server changed by hand starts its own stint, so a block before its address is learned lands on it', async () => {
  let changes = 0
  const log = new IdentityLog({ store: memoryStore(), now: clock(), onChange: () => { changes++ } })
  await log.observeServer('A#1')
  await log.record({ type: 'play', videoId: 'a', ip: '192.0.2.1' })
  const before = changes
  await log.observeServer('B#2')
  assert.equal(changes, before + 1, 'Settings hears about the new server')
  await log.record({ type: 'block', kind: 'ip-block', videoId: 'b' })
  await log.record({ type: 'play', videoId: 'c', ip: '192.0.2.2' })
  const byKey = Object.fromEntries((await log.view()).addresses.map(item => [item.key, item]))
  assert.equal(byKey['192.0.2.2'].blocks, 1)
  assert.equal(byKey['192.0.2.2'].plays, 1)
  assert.equal(byKey['192.0.2.1'].blocks, 0)
  assert.equal(byKey['server:B#2'], undefined)
  assert.equal(byKey['192.0.2.2'].medianTimeToBlockMs, null, 'no Quick switch, so no time since one')
})

test('a failed token keeps its video id', async () => {
  const log = new IdentityLog({ store: memoryStore(), now: clock() })
  await log.record({ type: 'token', action: 'failed', videoId: 'abc', message: 'BotGuard failed' })
  assert.equal((await log.view()).events[0].videoId, 'abc')
})

test('the history keeps only the newest events', async () => {
  const log = new IdentityLog({ store: memoryStore(), now: clock(), max: 3 })
  for (const id of ['a', 'b', 'c', 'd', 'e']) await log.record({ type: 'play', videoId: id })
  assert.deepEqual((await log.view()).events.map(e => e.videoId), ['e', 'd', 'c'])
  await log.clear()
  assert.equal((await log.view()).events.length, 0)
})

test('a broken saved file starts an empty history', async () => {
  const log = new IdentityLog({ store: { read: async () => { throw new Error('bad json') }, write: async () => {} }, now: clock() })
  assert.deepEqual((await log.view()).events, [])
})

test('verdicts and time to first block per address', () => {
  const day = 24 * 3_600_000
  const now = 10 * day
  const events = [
    { type: 'switch', result: 'switched', server: 'A', at: 1 * day },
    ...[1, 2, 3].map(i => ({ type: 'play', ip: '192.0.2.1', server: 'A', at: 1 * day + i })),
    { type: 'switch', result: 'switched', server: 'B', at: 2 * day },
    { type: 'block', ip: '192.0.2.2', server: 'B', at: 2 * day + 600_000, sinceSwitchMs: 600_000 },
    { type: 'block', ip: '192.0.2.2', server: 'B', at: 2 * day + 900_000, sinceSwitchMs: 900_000 },
    { type: 'play', ip: '192.0.2.2', server: 'B', at: 3 * day },
    { type: 'switch', result: 'switched', server: 'C', at: now - 3_600_000 },
    { type: 'block', ip: '192.0.2.3', server: 'C', at: now - 1_800_000, sinceSwitchMs: 1_800_000 },
    { type: 'play', server: 'D', at: now - 10 }
  ]
  const byKey = Object.fromEntries(summarize(events, now).map(item => [item.key, item]))
  assert.equal(byKey['192.0.2.1'].verdict, 'good')
  assert.equal(byKey['192.0.2.1'].worked, 100)
  assert.equal(byKey['192.0.2.2'].verdict, 'mixed', 'blocked days ago and played since')
  assert.equal(byKey['192.0.2.2'].medianTimeToBlockMs, 600_000, 'only the first block of a stint counts')
  assert.equal(byKey['192.0.2.2'].worked, 33)
  assert.equal(byKey['192.0.2.3'].verdict, 'blocked')
  assert.equal(byKey['server:D'].verdict, 'new')
  assert.equal(addressKey({}), 'unknown')
})

test('a block before YouTube showed the address counts for the address the stint learned', () => {
  const events = [
    { type: 'switch', result: 'switched', server: 'CH#4', at: 0 },
    { type: 'block', server: 'CH#4', at: 10, sinceSwitchMs: 10 },
    { type: 'play', server: 'CH#4', ip: '192.0.2.20', at: 20 }
  ]
  const [only, ...rest] = summarize(events, 30)
  assert.equal(rest.length, 0)
  assert.equal(only.ip, '192.0.2.20')
  assert.equal(only.blocks, 1)
  assert.equal(only.plays, 1)
  assert.equal(only.medianTimeToBlockMs, 10)
})

test('durations and the copied text', () => {
  assert.equal(formatDuration(45_000), '45 s')
  assert.equal(formatDuration(12 * 60_000), '12 min')
  assert.equal(formatDuration(185 * 60_000), '3 h 5 min')
  assert.equal(formatDuration(52 * 3_600_000), '2 d 4 h')
  assert.equal(formatDuration(undefined), '')
  const text = historyAsText({
    current: { server: 'CA#1', ip: '192.0.2.1', since: 0 },
    addresses: summarize([{ type: 'play', ip: '192.0.2.1', server: 'CA#1', at: 0 }], 0),
    events: [{ type: 'play', at: 0 }]
  }, () => 'played', () => 'T')
  assert.match(text, /Now: server CA#1, address 192\.0\.2\.1/)
  assert.match(text, /new\tCA#1\t192\.0\.2\.1\t1\t0\t100%/)
  assert.match(text, /T\tplay\tplayed/)
})
