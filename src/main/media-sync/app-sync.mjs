// Optional sync (automatic unless paused, or on demand). App writes stay in NeDB; SQLite journals an idempotent projection across files.
import { randomUUID, recordKey, validatePayload, fail, isLibrary, isList } from './protocol.mjs'
import { Client } from './client.mjs'
import { librarySnapshot, projectLibrary } from './library.mjs'
import { profileSnapshot, projectProfile, reconcileProfileSubscription } from './profiles.mjs'
import { listSnapshot, projectList } from './lists.mjs'
// Only the newest watched videos are offered for sync (history and resume). Older ones stay shared if they already were
// (no removal is sent because a video aged out), so a first sync of a large library stays bounded (#224).
export const HISTORY_WINDOW = 2000
export const same = (a, b) => a?.kind === b?.kind && a?.id === b?.id && (a?.searchedAtMs ?? null) === (b?.searchedAtMs ?? null) && (a?.positionMs ?? null) === (b?.positionMs ?? null) && (a?.watchedAtMs ?? null) === (b?.watchedAtMs ?? null) && (a?.name ?? null) === (b?.name ?? null) && JSON.stringify(a?.items ?? null) === JSON.stringify(b?.items ?? null) && (a?.bgColor ?? null) === (b?.bgColor ?? null) && (a?.textColor ?? null) === (b?.textColor ?? null)
export class AppSync {
  constructor (filename, config, models, changed = () => {}) {
    this.client = new Client(filename, config.endpoint, config.credential, config.keys)
    this.models = models; this.changed = changed; this.chain = Promise.resolve(); this.syncing = false
    this.client.state.baseline ??= {}; this.client.save()
    this.client.beforePullPage = () => this.gate(async () => { await this.recover(); await this.capture() })
  }

  gate (fn) { const next = this.chain.then(fn); this.chain = next.catch(() => {}); return next }
  // Keys the service already knows (or this device already offered). Their items stay in the snapshot even outside the
  // history and search windows, so a removal is only ever sent for something deleted here.
  known () {
    const s = this.client.state; const known = new Set(Object.keys(s.baseline ?? {}))
    for (const [key, record] of Object.entries(s.local)) if (record.operation === 'put') known.add(key)
    return known
  }

  async snapshot () {
    const result = {}; const known = this.known(); const profiles = await this.models.profiles.find(); const history = await this.models.history.find()
    for (const channel of profiles.find(p => p._id === 'allChannels')?.subscriptions ?? []) {
      const p = { kind: 'subscription', provider: 'youtube', id: channel.id }
      try { validatePayload(p); result[recordKey(this.client.keys, p)] = p } catch { /* Unsupported identities remain local. */ }
    }
    const recent = [...history].sort((a, b) => (b.timeWatched ?? 0) - (a.timeWatched ?? 0))
    recent.forEach((row, index) => {
      // A position of 0 is no saved position: none is offered, and a cleared one is removed on the other devices.
      if (typeof row.watchProgress !== 'number' || !(row.watchProgress > 0)) return
      const p = { kind: 'resume', provider: 'youtube', id: row.videoId, positionMs: Math.round(row.watchProgress * 1000), sessionId: randomUUID(), checkpointSeq: 0 }
      try { validatePayload(p); const key = recordKey(this.client.keys, p); if (index < HISTORY_WINDOW || known.has(key)) result[key] = p } catch { /* Invalid/nonportable progress remains local. */ }
    })
    if (this.client.state.libraryEnabled) Object.assign(result, await librarySnapshot(this.models, this.client.keys, recent, { window: HISTORY_WINDOW, known }))
    if (this.client.state.profilesEnabled) Object.assign(result, await profileSnapshot(this.models, this.client.keys))
    if (this.client.state.listsEnabled) Object.assign(result, await listSnapshot(this.models, this.client.keys, known))
    return result
  }

  async capture (basis = null) {
    const c = this.client; const prior = structuredClone(c.state); const current = await this.snapshot()
    try {
      // Each checkpoint batch and its baseline commit in the same SQLite row.
      const save = c.save.bind(c); c.save = () => {}
      try {
        for (const key of new Set([...Object.keys(current), ...Object.keys(c.state.baseline)])) {
          const p = current[key]; const old = c.state.baseline[key]
          if (!same(p, old)) { c.edit(p ?? old, p ? 'put' : 'remove'); const entry = c.state.pending.at(-1); if ((this.syncBase || basis) && !entry.predecessor) entry.baseRevision = (this.syncBase ?? basis)[key]?.revision ?? 0 }
        }
        c.state.baseline = current
      } finally { c.save = save }
      c.save()
    } catch (error) { c.state = prior; throw error }
  }

  async recover () {
    const c = this.client; const journal = c.state.projection
    if (!journal) return
    const current = await this.snapshot(); const projected = new Set(); this.rows = null; this.touched = { settings: new Set(), searchHistory: false }
    for (const [key, record] of Object.entries(journal.target)) {
      const desired = record.operation === 'put' ? record.payload : undefined
      if (!same(current[key], journal.before[key]) && !same(current[key], desired)) {
        // A local edit after a crash wins locally and becomes an explicit pending mutation.
        continue
      }
      await this.project(record); projected.add(key)
    }
    c.state.baseline = structuredClone(journal.before)
    // Adopt successfully projected values without echoing them back to the service.
    const after = await this.snapshot()
    for (const [key, record] of Object.entries(journal.target)) {
      // History and searches keep the latest time, so an older received time cannot erase a later local one; the newer
      // time is sent back so every device and the service converge on it.
      if (projected.has(key) && record.operation === 'put' && ((record.payload.kind === 'history' && after[key]?.watchedAtMs > record.payload.watchedAtMs) || (record.payload.kind === 'search' && after[key]?.searchedAtMs > record.payload.searchedAtMs))) {
        c.edit(after[key]); c.state.baseline[key] = after[key]
      } else if (same(after[key], record.operation === 'put' ? record.payload : undefined)) {
        if (after[key]) c.state.baseline[key] = after[key]; else delete c.state.baseline[key]
      }
    }
    this.rows = null; const touched = this.touched; this.touched = null
    delete c.state.projection; c.save(); await this.capture(journal.basis); await this.changed(touched)
  }

  // History rows by video ID for one recovery pass, so projecting thousands of records reads the history once.
  async historyRow (videoId) {
    this.rows ??= new Map((await this.models.history.find()).map(row => [row.videoId, row]))
    return this.rows.get(videoId)
  }

  async upsertHistory (row) { await this.models.history.upsert(row); this.rows?.set(row.videoId, row) }

  async project (record) {
    const p = record.payload
    if (isList(p.kind)) {
      if (!this.client.state.listsEnabled) fail('lists_upgrade_required')
      const changed = await projectList(this.models, record)
      for (const id of changed.settings ?? []) this.touched?.settings.add(id)
      if (changed.searchHistory && this.touched) this.touched.searchHistory = true
      return
    }
    if (p.kind === 'profile' || p.kind === 'profile-member') {
      if (!this.client.state.profilesEnabled) fail('profiles_upgrade_required')
      return projectProfile(this.models, record, this.client.state)
    }
    if (isLibrary(p.kind)) { if (!this.client.state.libraryEnabled) fail('library_upgrade_required'); return projectLibrary(this.models, record, { row: id => this.historyRow(id), upsert: row => this.upsertHistory(row) }) }
    if (p.kind === 'subscription') {
      const profiles = await this.models.profiles.find()
      const main = profiles.find(row => row._id === 'allChannels') ?? { _id: 'allChannels', name: 'All Channels', bgColor: '#000000', textColor: '#FFFFFF', subscriptions: [] }
      if (record.operation === 'remove') {
        // Remove from named profiles too: they are subsets of the allChannels library.
        for (const profile of profiles) if (profile.subscriptions.some(row => row.id === p.id)) await this.models.profiles.upsert({ ...profile, subscriptions: profile.subscriptions.filter(row => row.id !== p.id) })
      } else if (!main.subscriptions.some(row => row.id === p.id)) {
        await this.models.profiles.upsert({ ...main, subscriptions: [...main.subscriptions, { id: p.id, name: p.id, thumbnail: '' }] })
      }
      if (this.client.state.profilesEnabled) await reconcileProfileSubscription(this.models, p.id, record.operation === 'remove')
    } else if (record.operation === 'remove') {
      // Remove only resume progress; unrelated watch-history metadata stays local.
      await this.models.history.clearWatchProgress(p.id); const row = this.rows?.get(p.id); if (row) { const { watchProgress, ...rest } = row; this.rows.set(p.id, rest) }
    } else {
      const old = await this.historyRow(p.id)
      await this.upsertHistory({ ...{ videoId: p.id, title: `Synced resume: ${p.id}`, author: '', authorId: '', published: 0, description: '', viewCount: 0, lengthSeconds: 0, timeWatched: 0, isLive: false, type: 'video' }, ...old, watchProgress: p.positionMs / 1000 })
    }
  }

  async sync (choice) {
    if (this.syncing) fail('client_busy'); this.syncing = true; this.syncBase = structuredClone(this.client.state.remote)
    try {
      await this.checkAccount()
      await this.gate(async () => { await this.recover(); await this.capture() })
      // Freeze projection atomically with the pull cursor, then idempotently apply NeDB files.
      const c = this.client; const save = c.save.bind(c)
      const flush = await c.flush(); if (flush.offline) return { ...this.status(), code: flush.code === 'rate_limited' ? 'sync_rate_limited' : 'offline' }
      const pullSave = () => { this.journal(); save() }
      c.save = pullSave
      try { await c.pull() } finally { c.save = save }
      await this.gate(async () => {
        await this.recover()
        if (choice) { for (const key of Object.keys(c.state.conflicts)) c.resolve(key, choice); this.journal(); c.save(); await this.recover() } else if (this.resolveResumeConflicts()) { this.journal(); c.save(); await this.recover() }
      })
      const second = await c.flush(); if (second.offline) return { ...this.status(), code: second.code === 'rate_limited' ? 'sync_rate_limited' : 'offline' }
      c.state.lastSyncComplete = true; c.state.lastSyncAt = Date.now(); c.save(); return this.status()
    } catch (error) { if (!error.code || error.name === 'TimeoutError') return { ...this.status(), code: 'offline' }; throw error } finally { this.syncing = false; this.syncBase = null }
  }

  // A resume conflict means two devices played the same video between syncs. The checkpoint made here
  // is re-sent on top of the newer remote revision, so the device used last wins and automatic sync
  // never stops for a playback position. Other kinds still wait for the user's choice.
  // Personal lists resolve the same way (#224): the device that changed an entry last wins, except that a search keeps
  // its newest time.
  resolveResumeConflicts () {
    const c = this.client; let resolved = 0
    for (const [key, conflict] of Object.entries(c.state.conflicts)) {
      const remote = c.state.remote[key]; const local = c.state.local[key]
      if (!(local?.payload.kind === 'resume' || isList(local?.payload.kind)) || !remote || remote.revision < conflict.revision) continue
      const newerRemoteSearch = local.payload.kind === 'search' && local.operation === 'put' && remote.operation === 'put' && remote.payload.searchedAtMs > local.payload.searchedAtMs
      c.resolve(key, newerRemoteSearch ? 'use-remote' : 'keep-local'); resolved += 1
    }
    return resolved
  }

  // Only records whose received state differs from what this device last captured need projecting; the rest already
  // match local data. Projecting every known record on each sync made large libraries slow (#224).
  journal () {
    const c = this.client; const target = {}
    for (const [key, record] of Object.entries(c.state.local)) if (!same(record.operation === 'put' ? record.payload : undefined, c.state.baseline[key])) target[key] = structuredClone(record)
    for (const [key, payload] of Object.entries(c.state.baseline)) if (!c.state.local[key]) target[key] = { payload, operation: 'remove' }
    c.state.projection = { before: structuredClone(c.state.baseline), basis: structuredClone(this.syncBase ?? c.state.remote), target }
  }

  // Asks the service which account this device belongs to (shown in settings), at most every six hours once known.
  // A service that answers also understands personal lists, so they switch on with the library (#224); an older
  // service answers 404 and lists stay off until it is updated.
  async checkAccount () {
    const s = this.client.state
    if (s.account && s.listsEnabled && Date.now() - (s.accountCheckedAt ?? 0) < 21600000) return
    let answer; try { answer = await this.client.account() } catch (error) { if (error?.code === 'unauthorized') throw error; return }
    await this.gate(() => {
      const state = this.client.state
      if (answer) { state.account = answer; if (state.libraryEnabled && !state.listsEnabled) state.listsEnabled = true } else state.account = null
      state.accountCheckedAt = Date.now(); this.client.save()
    })
  }

  enableLibrary () { this.client.state.libraryEnabled = true; this.client.save(); return this.status() }
  enableProfiles () { this.client.state.profilesEnabled = true; this.client.save(); return this.status() }
  // Automatic sync is on unless the user paused it (default for new and existing enrollments).
  setAutoSync (on) { this.client.state.autoSync = !!on; this.client.save(); return this.status() }
  autoSyncEnabled () { return this.client.state.autoSync !== false }
  status () { const s = this.client.state; return { enabled: true, autoSync: s.autoSync !== false, lastSyncAt: s.lastSyncAt ?? null, libraryEnabled: !!s.libraryEnabled, profilesEnabled: !!s.profilesEnabled, listsEnabled: !!s.listsEnabled, account: s.account?.account ?? null, deviceName: s.account?.device ?? null, code: s.blocked ? 'restored_service' : Object.keys(s.conflicts).length ? 'conflict' : s.pending.length ? 'pending' : s.lastSyncComplete ? 'synced' : 'ready', pending: s.pending.length, conflicts: Object.keys(s.conflicts).length } }
  close () { this.client.close() }
}
