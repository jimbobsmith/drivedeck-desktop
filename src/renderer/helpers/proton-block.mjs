// What DD FreeTube does when YouTube blocks the address it plays from.
// Pure rules, kept apart from the Watch page so they can be tested.

export const SWITCH_MODES = Object.freeze(['automatic', 'ask', 'off'])
export const DEFAULT_SWITCH_MODE = 'automatic'

// The apostrophe is char code 8217, the one YouTube uses.
const BOT_MESSAGE = 'Sign in to confirm you’re not a bot'

/** The kind of block a local API playability status shows, or null. */
export function blockFromPlayability (playabilityStatus) {
  if (!playabilityStatus) return null
  if (playabilityStatus.status !== 'LOGIN_REQUIRED' && playabilityStatus.status !== 'UNPLAYABLE') return null
  return playabilityStatus.reason === BOT_MESSAGE ? 'ip-block' : null
}

/**
 * The block a full captcha page shows, or null. YouTube then sends only the
 * bot check and no watch page (no primary info), so the rest of the video
 * information cannot be read: the block has to be caught before it is.
 * Upstream FreeTube #10162 made the same check for its own message.
 */
export function blockWithoutWatchPage (videoInfo) {
  if (!videoInfo || videoInfo.primary_info) return null
  return blockFromPlayability(videoInfo.playability_status)
}

/**
 * Stream errors are not proof of an address block. Only streams this computer
 * fetches itself count: a proxied stream comes from someone else's address.
 */
export function streamFailureKind ({ httpStatus, expired, streamsFromThisComputer }) {
  if (!streamsFromThisComputer) return null
  if (httpStatus === 429) return 'rate-limit'
  // An expired watch session also answers 403; a new address does not fix it.
  if (httpStatus === 403 && !expired) return 'stream-403'
  return null
}

/**
 * The first thing the Watch page shows for a block.
 * @returns {'none' | 'unavailable' | 'busy' | 'switch' | 'ask' | 'join'}
 */
export function decide ({ mode, protonCode }) {
  if (mode === 'off' || protonCode === 'unsupported' || protonCode === 'unauthorized') return 'none'
  if (protonCode === 'unavailable' || protonCode === 'unknown') return 'unavailable'
  if (protonCode === 'busy') return 'busy'
  // A switch already running (from another window) is joined, not asked about.
  if (protonCode === 'switching') return 'join'
  if (protonCode !== 'ready') return 'busy'
  return mode === 'automatic' ? 'switch' : 'ask'
}

/**
 * The address YouTube saw this computer at, from its own stream URLs: they
 * carry it as `ip=` (query) or `/ip/<address>/` (manifest paths). No third
 * party is asked. '' when there is none (a block before any stream).
 * @param {{ server_abr_streaming_url?: string, dash_manifest_url?: string, hls_manifest_url?: string, adaptive_formats?: { url?: string }[], formats?: { url?: string }[] } | undefined} streamingData
 */
export function exitIpFromStreamingData (streamingData) {
  if (!streamingData) return ''
  const urls = [
    streamingData.server_abr_streaming_url,
    streamingData.dash_manifest_url,
    streamingData.hls_manifest_url,
    ...(streamingData.adaptive_formats ?? []).slice(0, 3).map(format => format?.url),
    ...(streamingData.formats ?? []).slice(0, 3).map(format => format?.url)
  ]
  for (const url of urls) {
    const ip = exitIpFromUrl(url)
    if (ip) return ip
  }
  return ''
}

/** The `ip` a googlevideo/YouTube URL carries, or ''. */
export function exitIpFromUrl (url) {
  if (typeof url !== 'string' || url === '') return ''
  let value
  try {
    const parsed = new URL(url)
    value = parsed.searchParams.get('ip') || decodeURIComponent(parsed.pathname.match(/\/ip\/([^/]+)/)?.[1] ?? '')
  } catch {
    return ''
  }
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) || /^[\da-f:]{2,39}$/i.test(value) ? value : ''
}
