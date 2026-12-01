// Real-size library against the actual platform service (#224). Needs a drivedeck-platform checkout:
// DD_PLATFORM_DIR=/path/to/drivedeck-platform node --test tools/fork/large-library.test.mjs
// Skipped without it. Synthetic data only; no provider requests.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { AppSync } from '../../src/main/media-sync/app-sync.mjs'
import { generateKeys } from '../../src/main/media-sync/protocol.mjs'
// Resolved before the test changes directory, so a relative checkout path works.
const platform = process.env.DD_PLATFORM_DIR && resolve(process.env.DD_PLATFORM_DIR)
const scratch = process.platform === 'win32' ? 'D:/tmp/dd' : tmpdir(); mkdirSync(scratch, { recursive: true })
const directory = mkdtempSync(join(scratch, 'freetube-large-library-'))
process.chdir(directory); delete process.env.IS_ELECTRON_MAIN
const hooks = registerHooks({ resolve (specifier, context, next) { try { return next(specifier, context) } catch (error) { if (context.parentURL?.includes('/src/datastores/') && specifier.startsWith('.')) return next(specifier + '.js', context); throw error } } })
const models = await import('../../src/datastores/handlers/base.js'); await models.loadDatastores(); hooks.deregister()
const HISTORY = Number(process.env.DD_LARGE_HISTORY ?? 6000); const SUBS = 400
const videoId = n => 'v' + String(n).padStart(10, '0')
const channelId = n => 'UC' + String(n).padStart(22, '0')
test('a FreeTube library of thousands of watched videos syncs to a second device', { skip: !platform && 'set DD_PLATFORM_DIR to a drivedeck-platform checkout', timeout: 900000 }, async t => {
  const source = name => import(pathToFileURL(join(platform, 'services/media-sync', name)).href)
  const { Store } = await source('store.mjs'); const { listen, stop } = await source('server.mjs')
  const store = new Store(join(directory, 'service.sqlite')); const owner = store.createOwner(); const keys = generateKeys()
  const one = store.enroll(owner.ownerId); const two = store.enroll(owner.ownerId)
  const { server, baseUrl } = await listen(store); t.after(async () => { await stop(server); store.close() })
  await models.history.deleteAll(); for (const p of await models.profiles.find()) await models.profiles.delete(p._id)
  const now = Date.now()
  await models.profiles.create({ _id: 'allChannels', name: 'All Channels', bgColor: '#000000', textColor: '#FFFFFF', subscriptions: Array.from({ length: SUBS }, (_, n) => ({ id: channelId(n), name: 'Channel ' + n, thumbnail: '' })) })
  // FreeTube keeps watchProgress on every history row; most are 0, some are part-watched.
  for (let n = 0; n < HISTORY; n++) await models.history.upsert({ videoId: videoId(n), title: 'Video ' + n, author: '', authorId: '', published: 0, description: '', viewCount: 0, lengthSeconds: 600, timeWatched: now - n * 60000, isLive: false, type: 'video', watchProgress: n % 10 === 0 ? 120 + n % 400 : 0 })
  const first = new AppSync(join(directory, 'one.sqlite'), { endpoint: baseUrl, credential: one, keys }, models); t.after(() => first.close())
  first.enableLibrary(); first.enableProfiles()
  const started = Date.now(); const result = await first.sync()
  const seconds = (Date.now() - started) / 1000
  t.diagnostic(`first device: ${result.code} in ${seconds.toFixed(1)} s, service sequence ${store.state(owner.ownerId).sequence}`)
  assert.equal(result.code, 'synced'); assert.equal(result.pending, 0)
  // Newest 2,000 videos, their 200 real resume positions, every subscription and Watch Later.
  assert.equal(store.state(owner.ownerId).sequence, 2000 + 200 + SUBS + 1)
  // A second device (the platform's reference client) receives exactly that.
  const { Client } = await source('client.mjs')
  const second = new Client(join(directory, 'two.sqlite'), baseUrl, two, keys); t.after(() => second.close())
  second.state.libraryEnabled = true; second.state.profilesEnabled = true; await second.pull()
  assert.equal(second.values('history').length, 2000); assert.equal(second.values('resume').length, 200); assert.equal(second.values('subscription').length, SUBS)
  // A sync with nothing new is quick: nothing is projected or sent again.
  const quiet = Date.now(); assert.equal((await first.sync()).code, 'synced'); const quietSeconds = (Date.now() - quiet) / 1000
  t.diagnostic(`second sync with nothing new: ${quietSeconds.toFixed(1)} s`); assert.ok(quietSeconds < 15); assert.equal(store.state(owner.ownerId).sequence, 2601)
  // Watching a new video shares it; the video that falls out of the window is not removed anywhere.
  await models.history.upsert({ videoId: videoId(999999), title: 'New', author: '', authorId: '', published: 0, description: '', viewCount: 0, lengthSeconds: 60, timeWatched: now + 60000, isLive: false, type: 'video', watchProgress: 0 })
  assert.equal((await first.sync()).code, 'synced'); await second.pull()
  assert.equal(second.values('history').length, 2001); assert.equal(store.state(owner.ownerId).sequence, 2602)
  // Deleting a shared video here removes it on the other device; a never-shared old one changes nothing remotely.
  await models.history.delete(videoId(5)); await models.history.delete(videoId(5999))
  assert.equal((await first.sync()).code, 'synced'); await second.pull()
  assert.equal(second.values('history').length, 2000); assert.equal(second.values('history').some(p => p.id === videoId(5)), false)
  // Videos uploaded by the other device all arrive here, including ones older than this device's window.
  for (let n = 0; n < 50; n++) second.edit({ kind: 'history', provider: 'youtube', version: 2, id: 'w' + String(n).padStart(10, '0'), watchedAtMs: now - 10_000_000_000 - n })
  await second.flush(); assert.equal((await first.sync()).code, 'synced')
  const local = new Set((await models.history.find()).map(row => row.videoId)); assert.equal(Array.from({ length: 50 }, (_, n) => 'w' + String(n).padStart(10, '0')).every(id => local.has(id)), true)
  const settled = store.state(owner.ownerId).sequence; assert.equal((await first.sync()).code, 'synced'); assert.equal(store.state(owner.ownerId).sequence, settled)
})
