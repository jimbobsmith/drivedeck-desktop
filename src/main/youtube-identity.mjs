// Forget the YouTube identity this computer has built up, so a new exit
// address (after a Proton Quick switch) is not linked to the old one.
//
// What links two addresses to one viewer is state YouTube handed out or
// derived: cookies (visitor id cookies, consent state tied to the old
// session), cached responses (a cached watch page carries the old
// visitorData and its proof-of-origin context), and the proof-of-origin
// (BotGuard) session. DD FreeTube already builds a fresh Innertube session
// for every request and drops YouTube's Set-Cookie headers, so this is the
// belt-and-braces for whatever slipped through, plus the one long-lived
// renderer session (search suggestions, handled by the renderer).
//
// Not touched, on purpose: subscriptions, history, playlists, profiles and
// settings (DD FreeTube's own data stores), the Proton settings, anything
// outside the YouTube/Google web domains. DD FreeTube has no YouTube sign-in,
// and it already deletes all of these cookies every time it quits.

import { shortHash } from './youtube-identity-log.mjs'

const DOMAIN_SUFFIXES = [
  'youtube.com',
  'youtube-nocookie.com',
  'youtubekids.com',
  'googlevideo.com',
  'google.com',
  'gstatic.com',
  'ytimg.com',
  'ggpht.com',
  'googleusercontent.com',
  'doubleclick.net'
]

// The two cookies DD FreeTube sets itself so YouTube pages load without the
// consent wall. They carry no identity, so they go back right after the reset.
export const CONSENT_COOKIES = [
  ...['https://www.youtube.com', 'https://youtube.com'].map(url => ({
    url, name: 'CONSENT', value: 'YES+', sameSite: 'no_restriction'
  })),
  { url: 'https://www.youtube.com', name: 'SOCS', value: 'CAI', sameSite: 'no_restriction' }
]

/** Is this cookie domain YouTube or Google web infrastructure? */
export function isYoutubeCookieDomain (domain) {
  const host = String(domain ?? '').replace(/^\./, '').toLowerCase()
  return DOMAIN_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`))
}

function cookieUrl (cookie) {
  const host = cookie.domain.replace(/^\./, '')
  return `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`
}

/**
 * @param {object} deps
 * @param {import('electron').Session} deps.session the app session
 * @param {() => Promise<void>} [deps.clearPoTokenSession] wipes the BotGuard session
 * @returns {Promise<{ cookies: number, visitorCookie: string, failed: string[] }>}
 *   how many cookies were removed, a short hash of the visitor id cookie that
 *   was removed (or ''), and the clean-up steps that failed
 */
export async function resetYoutubeIdentity ({ session, clearPoTokenSession }) {
  const failed = []
  const all = await session.cookies.get({}).catch(() => {
    failed.push('cookie-read')
    return []
  })
  const mine = all.filter(cookie => isYoutubeCookieDomain(cookie.domain))
  // Only a hash is kept, for the history: enough to see the visitor id changed.
  const visitorCookie = shortHash(mine.find(cookie => cookie.name === 'VISITOR_INFO1_LIVE')?.value ?? '')
  let removed = 0
  for (const cookie of mine) {
    try {
      await session.cookies.remove(cookieUrl(cookie), cookie.name)
      removed++
    } catch {}
  }

  // Each clean-up is independent: one failing must not skip the others, and above
  // all must not skip putting the consent cookies back.
  const attempt = async (name, work) => { try { await work() } catch { failed.push(name) } }
  // Cached pages and service worker state from the old address.
  await attempt('cache', () => session.clearCache())
  await attempt('service-workers', () => session.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }))
  await attempt('po-token-session', () => clearPoTokenSession?.())

  for (const cookie of CONSENT_COOKIES) {
    try { await session.cookies.set(cookie) } catch {}
  }
  await attempt('cookie-flush', () => session.cookies.flushStore?.())
  if (removed < mine.length) failed.push('cookies')
  return { cookies: removed, visitorCookie, failed }
}
