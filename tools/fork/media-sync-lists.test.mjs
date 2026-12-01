// Personal lists, the history window and the batched outbox (#224), against FreeTube's real NeDB handlers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AppSync, HISTORY_WINDOW } from '../../src/main/media-sync/app-sync.mjs'
import { listSnapshot, projectList, SEARCH_WINDOW } from '../../src/main/media-sync/lists.mjs'
import { generateKeys, open, randomUUID, recordKey, validatePayload } from '../../src/main/media-sync/protocol.mjs'
const scratch = process.platform === 'win32' ? 'D:/tmp/dd' : tmpdir(); mkdirSync(scratch, { recursive: true })
const directory = mkdtempSync(join(scratch, 'freetube-lists-test-'))
process.chdir(directory); delete process.env.IS_ELECTRON_MAIN
const hooks = registerHooks({ resolve (specifier, context, next) { try { return next(specifier, context) } catch (error) { if (context.parentURL?.includes('/src/datastores/') && specifier.startsWith('.')) return next(specifier + '.js', context); throw error } } })
const models = await import('../../src/datastores/handlers/base.js'); await models.loadDatastores(); hooks.deregister()
const channel = n => 'UC' + String(n).padStart(22, '0')
const video = n => 'v' + String(n).padStart(10, '0')
const setting = async id => (await models.settings.find()).find(row => row._id === id)?.value
const config = () => ({ schema: 'drivedeck.media-sync.enrollment.v1', endpoint: 'http://127.0.0.1:8789', credential: { protocol: 1, ownerId: randomUUID(), deviceId: randomUUID(), token: generateKeys().encryptionKey, serverGeneration: randomUUID() }, keys: generateKeys() })
async function reset () {
  await models.history.deleteAll(); await models.searchHistory.deleteAll()
  for (const p of await models.profiles.find()) await models.profiles.delete(p._id)
  for (const id of ['channelsHidden', 'forbiddenTitles']) await models.settings.upsert(id, '[]')
  await models.settings.upsert('rememberSearchHistory', true)
}
const byKind = (records, kind) => Object.values(records).filter(p => p.kind === kind)

test('searches, hidden channels by ID and name and blocked words become exact version 4 records', async () => {
  await reset(); const keys = generateKeys()
  await models.searchHistory.upsert({ _id: 'road trip music', lastUpdatedAt: 1700000000000.4 })
  await models.searchHistory.upsert({ _id: ' padded ', lastUpdatedAt: 1700000000001 })
  await models.settings.upsert('channelsHidden', JSON.stringify([{ name: channel(1), preferredName: 'Loud Channel', icon: 'x' }, { name: 'Clickbait Central', preferredName: '', icon: '' }, channel(2), { name: channel(3), invalid: true }]))
  await models.settings.upsert('forbiddenTitles', JSON.stringify(['spoiler', '', 'x'.repeat(161)]))
  const records = await listSnapshot(models, keys, new Set())
  for (const [key, p] of Object.entries(records)) { assert.deepEqual(validatePayload(p), p); assert.equal(recordKey(keys, p), key) }
  assert.deepEqual(byKind(records, 'search'), [{ kind: 'search', provider: 'youtube', version: 4, id: 'road trip music', searchedAtMs: 1700000000000 }])
  assert.deepEqual(byKind(records, 'hidden-channel').map(p => [p.id, p.name]), [[channel(1), 'Loud Channel'], [channel(2), ''], [channel(3), '']])
  assert.deepEqual(byKind(records, 'hidden-name').map(p => p.id), ['Clickbait Central'])
  assert.deepEqual(byKind(records, 'blocked-word').map(p => p.id), ['spoiler'])
})

test('only the newest 200 searches are offered, but a search already shared stays shared', async () => {
  await reset(); const keys = generateKeys()
  for (let n = 0; n < SEARCH_WINDOW + 30; n++) await models.searchHistory.upsert({ _id: 'search ' + n, lastUpdatedAt: 1700000000000 - n })
  const records = await listSnapshot(models, keys, new Set())
  assert.equal(byKind(records, 'search').length, SEARCH_WINDOW)
  const old = { kind: 'search', provider: 'youtube', version: 4, id: 'search ' + (SEARCH_WINDOW + 10), searchedAtMs: 1700000000000 - SEARCH_WINDOW - 10 }
  const known = await listSnapshot(models, keys, new Set([recordKey(keys, old)]))
  assert.equal(byKind(known, 'search').length, SEARCH_WINDOW + 1); assert.ok(byKind(known, 'search').some(p => p.id === old.id))
})

test('received list records update FreeTube search history and distraction settings without duplicates', async () => {
  await reset()
  const put = payload => projectList(models, { payload, operation: 'put' }); const remove = payload => projectList(models, { payload, operation: 'remove' })
  const search = { kind: 'search', provider: 'youtube', version: 4, id: 'cats', searchedAtMs: 2000 }
  assert.deepEqual(await put(search), { searchHistory: true })
  await put({ ...search, searchedAtMs: 1000 })
  assert.deepEqual((await models.searchHistory.find()).map(r => [r._id, r.lastUpdatedAt]), [['cats', 2000]])
  await remove(search); assert.deepEqual(await models.searchHistory.find(), [])
  await models.settings.upsert('rememberSearchHistory', false); assert.deepEqual(await put(search), {}); assert.deepEqual(await models.searchHistory.find(), [])
  const hidden = { kind: 'hidden-channel', provider: 'youtube', version: 4, id: channel(7), name: 'Seven' }
  assert.deepEqual(await put(hidden), { settings: ['channelsHidden'] }); assert.deepEqual(await put(hidden), {})
  await put({ kind: 'hidden-name', provider: 'youtube', version: 4, id: 'Some Name' })
  assert.deepEqual(JSON.parse(await setting('channelsHidden')), [{ name: channel(7), preferredName: 'Seven', icon: '' }, { name: 'Some Name', preferredName: '', icon: '' }])
  await remove(hidden); assert.deepEqual(JSON.parse(await setting('channelsHidden')).map(e => e.name), ['Some Name'])
  const word = { kind: 'blocked-word', provider: 'youtube', version: 4, id: 'spoiler' }
  await put(word); await put(word); assert.deepEqual(JSON.parse(await setting('forbiddenTitles')), ['spoiler'])
  await remove(word); assert.deepEqual(JSON.parse(await setting('forbiddenTitles')), [])
})

test('resume positions of 0 are not offered, and only the newest watched videos are, unless already shared', async t => {
  await reset(); const app = new AppSync(join(directory, randomUUID() + '.sqlite'), config(), models); t.after(() => app.close())
  app.enableLibrary()
  for (let n = 0; n < HISTORY_WINDOW + 5; n++) await models.history.upsert({ videoId: video(n), title: 't', timeWatched: 1700000000000 - n * 1000, watchProgress: n === 0 || n === HISTORY_WINDOW + 1 ? 30 : 0 })
  await app.capture()
  const pending = app.client.state.pending.map(p => p.payload)
  assert.equal(pending.filter(p => p.kind === 'history').length, HISTORY_WINDOW)
  assert.deepEqual(pending.filter(p => p.kind === 'resume').map(p => [p.id, p.positionMs]), [[video(0), 30000]])
  assert.ok(app.client.state.pending.every(p => typeof p.key === 'string' && p.key === recordKey(app.client.keys, p.payload)))
  // A newer watch pushes the oldest shared video out of the window; it is not removed.
  const before = app.client.state.pending.length
  await models.history.upsert({ videoId: video(99999), title: 't', timeWatched: 1800000000000, watchProgress: 0 })
  await app.capture()
  assert.deepEqual(app.client.state.pending.slice(before).map(p => [p.operation, p.payload.kind, p.payload.id]), [['put', 'history', video(99999)]])
  // Rewinding to the start clears the saved position on the other devices.
  await models.history.upsert({ videoId: video(0), title: 't', timeWatched: 1700000000000, watchProgress: 0 })
  await app.capture()
  assert.deepEqual(app.client.state.pending.at(-1).operation, 'remove'); assert.equal(app.client.state.pending.at(-1).payload.kind, 'resume')
})

test('list conflicts resolve without the user: the last device wins, a search keeps its newest time', async t => {
  await reset(); const app = new AppSync(join(directory, randomUUID() + '.sqlite'), config(), models); t.after(() => app.close())
  const c = app.client; c.state.listsEnabled = true
  const word = { kind: 'blocked-word', provider: 'youtube', version: 4, id: 'spoiler' }
  const older = { kind: 'search', provider: 'youtube', version: 4, id: 'cats', searchedAtMs: 1000 }
  const newer = { ...older, searchedAtMs: 2000 }
  for (const [local, operation, remote, remoteOperation] of [[word, 'remove', word, 'put'], [older, 'put', newer, 'put']]) {
    const key = c.edit(local, operation); c.state.remote[key] = { revision: 5, payload: remote, operation: remoteOperation, epoch: 0 }; c.state.conflicts[key] = { revision: 5, code: 'revision_conflict' }
  }
  assert.equal(app.resolveResumeConflicts(), 2); assert.deepEqual(c.state.conflicts, {})
  assert.deepEqual(c.state.pending.map(p => [p.operation, p.payload.kind, p.payload.searchedAtMs ?? null]), [['remove', 'blocked-word', null]])
  assert.equal(c.state.local[recordKey(c.keys, older)].payload.searchedAtMs, 2000)
})

test('account answers and personal lists switch on together with a service that supports them', async t => {
  await reset(); const app = new AppSync(join(directory, randomUUID() + '.sqlite'), config(), models); t.after(() => app.close())
  app.enableLibrary(); let answer = null
  app.client.account = async () => answer
  await app.checkAccount(); assert.equal(app.status().listsEnabled, false); assert.equal(app.status().account, null)
  answer = { account: 'jr', device: 'DD FreeTube on MSI' }; await app.checkAccount()
  assert.deepEqual([app.status().listsEnabled, app.status().account, app.status().deviceName], [true, 'jr', 'DD FreeTube on MSI'])
  app.client.account = async () => { const error = new Error('down'); error.name = 'TypeError'; throw error }
  app.client.state.accountCheckedAt = 0; await app.checkAccount(); assert.equal(app.status().account, 'jr')
})

test('a first upload seals new changes in one save and saves receipts in batches, keeping predecessor revisions', async t => {
  await reset(); const app = new AppSync(join(directory, randomUUID() + '.sqlite'), config(), models); t.after(() => app.close())
  const c = app.client; const save = c.save.bind(c); let saves = 0; c.save = () => { saves += 1; save() }
  const capture = c.save; c.save = () => {}
  for (let n = 0; n < 500; n++) c.edit({ kind: 'history', provider: 'youtube', version: 2, id: video(n), watchedAtMs: 1700000000000 + n })
  const first = { kind: 'blocked-word', provider: 'youtube', version: 4, id: 'spoiler' }; c.edit(first); c.edit(first, 'remove')
  c.save = capture; saves = 0
  let revision = 0; const sent = []
  c.request = async (path, method, wire) => { sent.push(open(c.keys, c.credential.ownerId, wire) && wire); return { status: 200, body: { protocol: 1, serverGeneration: c.state.generation, revision: ++revision } } }
  assert.deepEqual(await c.flush(), { pending: 0 })
  assert.ok(saves <= 1 + 1 + Math.ceil(502 / 50) + 2, `saved ${saves} times`)
  // The removal waited for the put to the same record and was sealed on top of its revision.
  assert.equal(sent.at(-1).operation, 'remove'); assert.equal(sent.at(-1).baseRevision, 501)
})

test('a received search older than the local one sends the newer time back', async t => {
  await reset(); const app = new AppSync(join(directory, randomUUID() + '.sqlite'), config(), models); t.after(() => app.close())
  const c = app.client; c.state.listsEnabled = true
  await models.searchHistory.upsert({ _id: 'cats', lastUpdatedAt: 5000 })
  const older = { kind: 'search', provider: 'youtube', version: 4, id: 'cats', searchedAtMs: 1000 }; const key = recordKey(c.keys, older)
  c.state.projection = { before: {}, basis: {}, target: { [key]: { payload: older, operation: 'put' } } }
  await app.recover()
  assert.deepEqual(c.state.pending.map(p => [p.operation, p.payload.kind, p.payload.searchedAtMs]), [['put', 'search', 5000]])
})
