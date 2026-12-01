// Personal lists (#224): search history, hidden channels and blocked title words, shared as version 4 records.
import { listText, recordKey, validatePayload } from './protocol.mjs'
// Only the newest searches are offered to other devices. One that falls out of this window stays shared if it already
// was (no removal is sent for age), so other devices never lose a search because this one searched more.
export const SEARCH_WINDOW = 200
const CHANNEL = /^UC[A-Za-z0-9_-]{22}$/
const list = value => { try { const parsed = JSON.parse(value ?? '[]'); return Array.isArray(parsed) ? parsed : [] } catch { return [] } }
async function setting (models, id) { return (await models.settings.find()).find(row => row._id === id)?.value }
const hiddenEntries = async models => list(await setting(models, 'channelsHidden')).map(entry => typeof entry === 'string' ? { name: entry, preferredName: '', icon: '' } : entry).filter(entry => entry && typeof entry.name === 'string')
export async function listSnapshot (models, keys, known) {
  const result = {}
  const add = (p, share = true) => { const key = recordKey(keys, validatePayload(p)); if (share || known.has(key)) result[key] = p }
  // FreeTube keeps the search text as _id and the last time as lastUpdatedAt, newest first.
  const searches = (await models.searchHistory.find()).filter(row => listText(row._id, 200) && Number.isFinite(row.lastUpdatedAt) && row.lastUpdatedAt >= 1)
  searches.sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt)
  searches.forEach((row, index) => add({ kind: 'search', provider: 'youtube', version: 4, id: row._id, searchedAtMs: Math.round(row.lastUpdatedAt) }, index < SEARCH_WINDOW))
  for (const entry of await hiddenEntries(models)) {
    if (CHANNEL.test(entry.name)) add({ kind: 'hidden-channel', provider: 'youtube', version: 4, id: entry.name, name: listText(entry.preferredName ?? '', 160, true) ? entry.preferredName ?? '' : '' })
    else if (listText(entry.name, 160)) add({ kind: 'hidden-name', provider: 'youtube', version: 4, id: entry.name })
  }
  for (const word of list(await setting(models, 'forbiddenTitles'))) if (listText(word, 160)) add({ kind: 'blocked-word', provider: 'youtube', version: 4, id: word })
  return result
}
// Applies one received list record to FreeTube's own stores. Returns the settings that changed, for the open windows.
export async function projectList (models, record) {
  const p = validatePayload(record.payload); const remove = record.operation === 'remove'
  if (p.kind === 'search') {
    if (remove) { await models.searchHistory.delete(p.id); return { searchHistory: true } }
    // Respect this device's choice not to remember searches.
    if (await setting(models, 'rememberSearchHistory') === false) return {}
    const old = (await models.searchHistory.find()).find(row => row._id === p.id)
    await models.searchHistory.upsert({ _id: p.id, lastUpdatedAt: Math.max(old?.lastUpdatedAt ?? 0, p.searchedAtMs) })
    return { searchHistory: true }
  }
  if (p.kind === 'blocked-word') {
    const words = list(await setting(models, 'forbiddenTitles')).filter(word => typeof word === 'string')
    const next = remove ? words.filter(word => word !== p.id) : words.includes(p.id) ? words : [...words, p.id]
    if (next.length === words.length && next.every((word, i) => word === words[i])) return {}
    await models.settings.upsert('forbiddenTitles', JSON.stringify(next)); return { settings: ['forbiddenTitles'] }
  }
  const entries = await hiddenEntries(models); const index = entries.findIndex(entry => entry.name === p.id)
  let next = entries
  if (remove) next = entries.filter(entry => entry.name !== p.id)
  else if (index < 0) next = [...entries, { name: p.id, preferredName: p.kind === 'hidden-channel' ? p.name : '', icon: '' }]
  // A received display name fills an empty one; a name this device already shows is kept.
  else if (p.kind === 'hidden-channel' && p.name && !entries[index].preferredName) next = entries.map((entry, i) => i === index ? { ...entry, preferredName: p.name } : entry)
  if (next === entries || (next.length === entries.length && next.every((entry, i) => entry === entries[i]))) return {}
  await models.settings.upsert('channelsHidden', JSON.stringify(next)); return { settings: ['channelsHidden'] }
}
