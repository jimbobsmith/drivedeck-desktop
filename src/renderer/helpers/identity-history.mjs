// Wording for the YouTube identity history (Settings). Pure, so it can be tested.

/** A short duration: 45 s, 12 min, 3 h 5 min, 2 d 4 h. '' when unknown. */
export function formatDuration (ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`
}

/** Symbol per verdict, so the state reads by shape and not only by colour. */
export const VERDICT_MARKS = Object.freeze({ good: '✓', mixed: '▲', blocked: '✕', new: '○' })

/** Symbol per event type. */
// U+FE0E keeps the play mark a text symbol, not a coloured emoji.
export const EVENT_MARKS = Object.freeze({ block: '✕', switch: '⇄', reset: '↺', play: '▶\uFE0E', token: '◆' })

/**
 * The whole history as plain text, for pasting into a bug report or a chat.
 * @param {{ current: object, addresses: object[], events: object[] }} view
 * @param {(event: object) => string} describe one line per event
 * @param {(at: number) => string} [time]
 */
export function historyAsText (view, describe, time = at => new Date(at).toISOString()) {
  const lines = []
  const { current } = view
  lines.push(`Now: server ${current.server || 'unknown'}, address ${current.ip || 'unknown'}` +
    (current.since ? `, switched ${time(current.since)}` : ''))
  lines.push('')
  lines.push('Addresses (verdict, server, address, played, blocked, worked %, median time to first block, last block)')
  for (const item of view.addresses) {
    lines.push([
      item.verdict,
      item.servers.join('/') || '-',
      item.ip || '-',
      item.plays,
      item.blocks,
      item.worked === null ? '-' : `${item.worked}%`,
      formatDuration(item.medianTimeToBlockMs) || '-',
      item.lastBlockAt ? time(item.lastBlockAt) : '-'
    ].join('\t'))
  }
  lines.push('')
  lines.push('Events, newest first')
  for (const event of view.events) {
    lines.push(`${time(event.at)}\t${event.type}\t${describe(event)}`)
  }
  return lines.join('\n')
}
