import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CONSENT_COOKIES, isYoutubeCookieDomain, resetYoutubeIdentity } from '../../src/main/youtube-identity.mjs'

function fakeSession (initial) {
  const jar = [...initial]
  const log = []
  return {
    jar,
    log,
    cookies: {
      get: async () => [...jar],
      remove: async (url, name) => {
        log.push(['remove', url, name])
        const host = new URL(url).hostname
        const index = jar.findIndex(c => c.name === name && c.domain.replace(/^\./, '') === host)
        if (index >= 0) jar.splice(index, 1)
      },
      set: async cookie => {
        log.push(['set', cookie.url, cookie.name])
        jar.push({ name: cookie.name, domain: new URL(cookie.url).hostname, path: '/', secure: true })
      },
      flushStore: async () => { log.push(['flush']) }
    },
    clearCache: async () => { log.push(['clearCache']) },
    clearStorageData: async options => { log.push(['clearStorageData', options.storages.join(',')]) }
  }
}

const cookie = (domain, name, secure = true) => ({ domain, name, path: '/', secure })

test('only YouTube and Google web domains count', () => {
  for (const domain of ['.youtube.com', 'www.youtube.com', '.google.com', 'rr1---sn-abc.googlevideo.com', 'i.ytimg.com', 'youtube.com']) {
    assert.equal(isYoutubeCookieDomain(domain), true, domain)
  }
  for (const domain of ['', undefined, 'example.com', 'notyoutube.com', 'youtube.com.evil.example', 'invidious.example']) {
    assert.equal(isYoutubeCookieDomain(domain), false, String(domain))
  }
})

test('the reset removes YouTube and Google cookies, leaves others, and restores the consent cookies', async () => {
  const session = fakeSession([
    cookie('.youtube.com', 'VISITOR_INFO1_LIVE'),
    cookie('.youtube.com', 'YSC'),
    cookie('.google.com', 'NID'),
    cookie('.googlevideo.com', 'anything', false),
    cookie('invidious.example', 'keepme')
  ])
  session.jar[0].value = 'CgtWaXNpdG9y'
  const result = await resetYoutubeIdentity({ session })
  assert.equal(result.cookies, 4)
  assert.match(result.visitorCookie, /^[\da-f]{8}$/, 'only a hash of the visitor id is reported')
  assert.notEqual(result.visitorCookie, 'CgtWaXNpdG9y')
  const names = session.jar.map(c => c.name).sort()
  assert.deepEqual(names, ['CONSENT', 'CONSENT', 'SOCS', 'keepme'])
  assert.ok(session.log.some(entry => entry[0] === 'remove' && entry[1] === 'http://googlevideo.com/'), 'insecure cookies use http')
  assert.equal(session.log.filter(entry => entry[0] === 'set').length, CONSENT_COOKIES.length)
})

test('the reset also clears cached pages, service workers and the proof-of-origin session, then flushes', async () => {
  const session = fakeSession([])
  let potoken = 0
  await resetYoutubeIdentity({ session, clearPoTokenSession: async () => { potoken++ } })
  assert.equal(potoken, 1)
  const kinds = session.log.map(entry => entry[0])
  assert.ok(kinds.includes('clearCache'))
  assert.ok(session.log.some(entry => entry[0] === 'clearStorageData' && entry[1] === 'serviceworkers,cachestorage'))
  assert.equal(kinds.at(-1), 'flush')
  // Consent cookies go back after the wipe, never before.
  assert.ok(kinds.indexOf('clearCache') < kinds.indexOf('set'))
})

test('a cookie that cannot be removed does not stop the rest of the reset', async () => {
  const session = fakeSession([cookie('.youtube.com', 'A'), cookie('.youtube.com', 'B')])
  const remove = session.cookies.remove
  session.cookies.remove = async (url, name) => {
    if (name === 'A') throw new Error('boom')
    return remove(url, name)
  }
  const result = await resetYoutubeIdentity({ session })
  assert.equal(result.cookies, 1)
  assert.ok(result.failed.includes('cookies'), 'the history hears that a cookie stayed')
  assert.ok(session.log.some(entry => entry[0] === 'clearCache'))
})

test('a cookie list that cannot be read is reported as failed', async () => {
  const session = fakeSession([])
  session.cookies.get = async () => { throw new Error('store locked') }
  const result = await resetYoutubeIdentity({ session })
  assert.ok(result.failed.includes('cookie-read'))
  assert.ok(session.log.some(entry => entry[0] === 'clearCache'), 'the other steps still run')
})

test('a failing clean-up still restores the consent cookies and runs the rest', async () => {
  const session = fakeSession([cookie('.youtube.com', 'VISITOR_INFO1_LIVE')])
  session.clearCache = async () => { throw new Error('cache busy') }
  let potoken = 0
  await resetYoutubeIdentity({
    session,
    clearPoTokenSession: async () => { potoken++; throw new Error('minter busy') }
  })
  const result = await resetYoutubeIdentity({ session: fakeSession([]) })
  assert.deepEqual(result.failed, [])
  assert.equal(potoken, 1)
  assert.ok(session.log.some(entry => entry[0] === 'clearStorageData'))
  assert.deepEqual(session.jar.map(c => c.name).sort(), ['CONSENT', 'CONSENT', 'SOCS'])
  assert.equal(session.log.at(-1)[0], 'flush')
})
