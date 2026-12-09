// A local history of the YouTube identity events on this computer: blocks,
// Proton Quick switches, identity resets, and whether playback then worked.
// It answers "which servers and addresses does YouTube block, and how fast?",
// which no public service can: YouTube publishes no reputation for addresses.
//
// Privacy: nothing here leaves the computer (it is not part of settings
// export or media sync). Visitor ids and tokens are never stored, only a
// short one-way hash, enough to see when one changed. The exit address is
// stored as YouTube saw it (the `ip` parameter of its own stream URLs), so the
// record can be kept per address.

import { createHash } from 'node:crypto'

export const MAX_EVENTS = 500
export const EVENT_TYPES = Object.freeze(['block', 'switch', 'reset', 'play', 'token'])
const RECENT_BLOCK_MS = 24 * 60 * 60 * 1000

/** First 8 hex digits of SHA-256: enough to tell two values apart, useless to replay. */
export function shortHash (value) {
  if (typeof value !== 'string' || value === '') return ''
  return createHash('sha256').update(value).digest('hex').slice(0, 8)
}

const text = (value, max = 80) => (typeof value === 'string' ? value.slice(0, max) : '')
const number = value => (Number.isFinite(value) ? Math.round(value) : undefined)

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/
const IPV6 = /^[\da-f:]{2,39}$/i
/** An address as YouTube wrote it, or '' when it does not look like one. */
export function cleanIp (value) {
  const ip = text(value, 39)
  return IPV4.test(ip) || (IPV6.test(ip) && ip.includes(':')) ? ip : ''
}

/**
 * Keep only the fields each event type may hold, so a token or cookie value
 * can never reach the file by mistake.
 */
export function sanitize (event) {
  if (!event || !EVENT_TYPES.includes(event.type)) return null
  const base = { type: event.type, at: number(event.at) ?? Date.now() }
  const where = {
    server: text(event.server, 40),
    ip: cleanIp(event.ip),
    sinceSwitchMs: number(event.sinceSwitchMs),
    stint: number(event.stint)
  }
  switch (event.type) {
    case 'block':
      return { ...base, ...where, kind: text(event.kind, 20), videoId: text(event.videoId, 20), visitor: text(event.visitor, 8) }
    case 'play':
      return { ...base, ...where, videoId: text(event.videoId, 20), visitor: text(event.visitor, 8), poToken: event.poToken === true, poTokenMs: number(event.poTokenMs) }
    case 'switch':
      return {
        ...base,
        result: text(event.result, 20),
        automatic: event.automatic === true,
        fromServer: text(event.fromServer, 40),
        fromIp: cleanIp(event.fromIp),
        server: text(event.server, 40),
        ms: number(event.ms),
        message: text(event.message, 160),
        stint: number(event.stint)
      }
    case 'reset':
      return {
        ...base,
        cookies: number(event.cookies) ?? 0,
        visitorCookie: text(event.visitorCookie, 8),
        failed: Array.isArray(event.failed) ? event.failed.map(item => text(item, 20)).filter(Boolean) : []
      }
    case 'token':
      return { ...base, ...where, action: text(event.action, 20), videoId: text(event.videoId, 20), visitor: text(event.visitor, 8), ms: number(event.ms), message: text(event.message, 160) }
  }
  return null
}

/** The key an event's address record is kept under: the IP when known, else the server. */
export function addressKey ({ ip, server }) {
  if (ip) return ip
  if (server) return `server:${server}`
  return 'unknown'
}

function median (values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

/**
 * The stint of each event, in time order: the stored one, or for events
 * without one, counted from successful switches.
 */
function stintCounter () {
  let counted = 0
  return event => {
    if (event.type === 'switch' && event.result === 'switched') counted++
    return Number.isFinite(event.stint) ? event.stint : counted
  }
}

/**
 * Our own record of each address: plays, blocks, how long after a switch the
 * first block came, and a plain verdict. Newest address first.
 * Verdicts: blocked (blocked in the last day, nothing played since), mixed
 * (blocked before), good (3+ plays, never blocked), new (too few plays).
 */
export function summarize (events, now = Date.now()) {
  const byKey = new Map()
  const entry = event => {
    const key = addressKey(event)
    if (!byKey.has(key)) {
      byKey.set(key, { key, ip: event.ip || '', servers: [], plays: 0, blocks: 0, firstAt: event.at, lastAt: event.at, lastBlockAt: null, lastPlayAt: null, timesToBlock: [] })
    }
    const item = byKey.get(key)
    if (event.server && !item.servers.includes(event.server)) item.servers.push(event.server)
    if (!item.ip && event.ip) item.ip = event.ip
    item.lastAt = Math.max(item.lastAt, event.at)
    return item
  }
  // A "stint" is the time on one address after one switch; its first block is
  // the time-to-block that address earned. A block can come before YouTube
  // showed the address (a bot check has no stream links), so events of a
  // stint without an address take the one the stint learned later.
  // Each event carries the stint it belongs to (a Quick switch, or the
  // address or server changing outside DD FreeTube, starts a new one).
  const sorted = [...events].sort((a, b) => a.at - b.at)
  const stintOf = stintCounter()
  const stintIp = new Map()
  for (const event of sorted) {
    const stint = stintOf(event)
    if (event.type !== 'switch' && event.ip && !stintIp.has(stint)) stintIp.set(stint, { ip: event.ip, server: event.server })
  }
  const stintOfAgain = stintCounter()
  const blockedStints = new Set()
  for (const original of sorted) {
    const stint = stintOfAgain(original)
    const learned = stintIp.get(stint)
    const event = !original.ip && learned && (!original.server || original.server === learned.server)
      ? { ...original, ip: learned.ip }
      : original
    if (event.type === 'play') {
      const item = entry(event)
      item.plays++
      item.lastPlayAt = event.at
    } else if (event.type === 'block') {
      const item = entry(event)
      item.blocks++
      item.lastBlockAt = event.at
      // Only a stint started by a switch has a time since the switch.
      if (!blockedStints.has(stint) && Number.isFinite(event.sinceSwitchMs)) {
        blockedStints.add(stint)
        item.timesToBlock.push(event.sinceSwitchMs)
      }
    }
  }
  return [...byKey.values()]
    .map(({ timesToBlock, ...item }) => {
      let verdict = 'new'
      if (item.blocks > 0 && item.lastBlockAt >= now - RECENT_BLOCK_MS && !(item.lastPlayAt > item.lastBlockAt)) verdict = 'blocked'
      else if (item.blocks > 0) verdict = 'mixed'
      else if (item.plays >= 3) verdict = 'good'
      const total = item.plays + item.blocks
      return {
        ...item,
        worked: total > 0 ? Math.round((item.plays / total) * 100) : null,
        medianTimeToBlockMs: median(timesToBlock),
        verdict
      }
    })
    .sort((a, b) => b.lastAt - a.lastAt)
}

/**
 * The log: events plus where this computer is now (server, address, since
 * when). `store` reads and writes the saved JSON; writes are queued so they
 * never interleave.
 */
export class IdentityLog {
  constructor ({ store, now = Date.now, max = MAX_EVENTS, onChange = () => {} }) {
    this.store = store
    this.now = now
    this.max = max
    this.onChange = onChange
    this.events = []
    this.current = { server: '', ip: '', since: null, visitor: '', stint: 0 }
    this.loaded = null
    this.writing = Promise.resolve()
  }

  load () {
    if (!this.loaded) {
      this.loaded = (async () => {
        try {
          const saved = await this.store.read()
          if (saved && Array.isArray(saved.events)) {
            this.events = saved.events.map(sanitize).filter(Boolean).slice(-this.max)
          }
          if (saved?.current && typeof saved.current === 'object') {
            this.current = {
              server: text(saved.current.server, 40),
              ip: cleanIp(saved.current.ip),
              since: number(saved.current.since) ?? null,
              visitor: text(saved.current.visitor, 8),
              stint: number(saved.current.stint) ?? 0
            }
          }
        } catch {
          // A missing or unreadable file starts an empty history.
        }
      })()
    }
    return this.loaded
  }

  save () {
    const snapshot = { version: 1, current: { ...this.current }, events: [...this.events] }
    this.writing = this.writing.then(() => this.store.write(snapshot)).catch(error => {
      console.error('Could not save the YouTube identity history', error)
    })
    return this.writing
  }

  /** Where this computer is now: the server it last switched to and the address YouTube last saw. */
  note ({ server, ip, visitor }) {
    if (server) this.current.server = text(server, 40)
    if (cleanIp(ip)) this.current.ip = cleanIp(ip)
    if (visitor) this.current.visitor = text(visitor, 8)
  }

  /**
   * The Proton app reported the server it is connected to. A different one
   * than we knew means the server changed outside DD FreeTube: the address we
   * knew is gone, and so is the time since the last switch.
   */
  async observeServer (server) {
    await this.load()
    const name = text(server, 40)
    if (!name || name === this.current.server) return
    const changed = this.current.server !== ''
    this.current = changed
      ? { server: name, ip: '', since: null, visitor: '', stint: this.current.stint + 1 }
      : { ...this.current, server: name }
    await this.save()
    this.onChange()
  }

  async record (raw) {
    await this.load()
    const at = this.now()
    const event = { ...raw, at }
    if (event.type === 'block' || event.type === 'play' || event.type === 'token') {
      const seen = cleanIp(event.ip)
      if (seen && this.current.ip && seen !== this.current.ip) {
        // The address changed without a switch from DD FreeTube (the VPN was
        // changed by hand): the server we knew no longer applies.
        this.current = { server: '', ip: seen, since: null, visitor: '', stint: this.current.stint + 1 }
      }
      // Fill in where this happened from what is known now.
      event.server ||= this.current.server
      event.ip = cleanIp(event.ip) || this.current.ip
      if (this.current.since !== null) event.sinceSwitchMs = at - this.current.since
      event.stint = this.current.stint
    }
    if (event.type === 'switch') {
      event.fromServer = this.current.server
      event.fromIp = this.current.ip
    }
    const clean = sanitize(event)
    if (!clean) return null
    if (clean.type === 'switch' && clean.result === 'switched') {
      // A new address: YouTube tells us which one with the next stream URL.
      clean.stint = this.current.stint + 1
      this.current = { server: clean.server, ip: '', since: at, visitor: '', stint: clean.stint }
    } else {
      this.note(clean)
    }
    this.events.push(clean)
    if (this.events.length > this.max) this.events.splice(0, this.events.length - this.max)
    await this.save()
    this.onChange()
    return clean
  }

  async view () {
    await this.load()
    return {
      current: { ...this.current },
      addresses: summarize(this.events, this.now()),
      events: [...this.events].reverse()
    }
  }

  async clear () {
    await this.load()
    this.events = []
    await this.save()
    this.onChange()
  }
}

/** A JSON file store, written to a temporary file first so a crash never leaves half a file. */
export function fileStore (path, fs) {
  return {
    async read () {
      try {
        return JSON.parse(await fs.readFile(path, 'utf8'))
      } catch (error) {
        if (error.code === 'ENOENT') return null
        throw error
      }
    },
    async write (value) {
      const temporary = `${path}.tmp`
      await fs.writeFile(temporary, JSON.stringify(value))
      await fs.rename(temporary, path)
    }
  }
}
