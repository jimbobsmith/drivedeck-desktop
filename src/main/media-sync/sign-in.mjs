// Sign in with the DriveDeck Platform account: one password, never sent
// (drivedeck-platform #242, #246; docs/accounts/SIGN_IN.md there). The password
// becomes an authenticator and an account key on this computer; the library
// keys come from the account's vault, which only that key opens. Must match
// services/accounts/web/sign-in.mjs; tools/fork/fixtures/sign-in-vector.json pins it.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, pbkdf2, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { b64, exact, fail, SyncError } from './protocol.mjs'
import { validateConfig } from './enrollment.mjs'
import { serviceOrigin, validLabel } from './connect.mjs'

export const SIGN_IN = Object.freeze({ iterations: 600000, salt: 'drivedeck.account.v1/', auth: 'drivedeck.account.v1/auth', wrap: 'drivedeck.account.v1/account-key-wrap', accountKeyData: 'drivedeck.account.v1/account-key/' })
const SERVICE = 'media-sync'
const derive = promisify(pbkdf2)
const hkdf = (key, info) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), info, 32))

export function validUsername (name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(name)) fail('invalid_username')
  return name
}
export async function signInSecrets (username, password) {
  validUsername(username)
  if (typeof password !== 'string' || !password) fail('invalid_password')
  const master = await derive(Buffer.from(password.normalize('NFC'), 'utf8'), Buffer.from(SIGN_IN.salt + username, 'utf8'), SIGN_IN.iterations, 32, 'sha256')
  return { master, authenticator: hkdf(master, SIGN_IN.auth).toString('base64url') }
}
export function seal (key, plaintext, aad, nonce = randomBytes(12)) {
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 }); cipher.setAAD(Buffer.from(aad, 'utf8'))
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString('base64url')
}
export function unseal (key, value, aad, code) {
  const bytes = b64(value, 12 + 16 + 1, 4096)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(aad, 'utf8')); decipher.setAuthTag(bytes.subarray(-16))
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()])
  } catch { fail(code) }
}
export const wrapAccountKey = (master, userId, accountKey, nonce) => seal(hkdf(master, SIGN_IN.wrap), accountKey, SIGN_IN.accountKeyData + userId, nonce)
export function unwrapAccountKey (master, userId, wrapped) {
  const key = unseal(hkdf(master, SIGN_IN.wrap), wrapped, SIGN_IN.accountKeyData + userId, 'account_key_unreadable')
  if (key.length !== 32) fail('account_key_unreadable')
  return key
}
export const vaultKey = accountKey => hkdf(accountKey, `drivedeck.${SERVICE}.v1/vault`)
export const sealVault = (accountKey, ownerId, keys, nonce) => seal(vaultKey(accountKey), Buffer.from(JSON.stringify(keys), 'utf8'), `drivedeck.${SERVICE}.v1/vault/${ownerId}`, nonce)
export function openVault (accountKey, ownerId, wrapped) {
  const text = unseal(vaultKey(accountKey), wrapped, `drivedeck.${SERVICE}.v1/vault/${ownerId}`, 'vault_unreadable').toString('utf8')
  let keys
  // Shape only here; validateConfig checks the key lengths before anything is saved.
  try { keys = JSON.parse(text); exact(keys, ['encryptionKey', 'routingKey']) } catch { fail('vault_unreadable') }
  if (typeof keys.encryptionKey !== 'string' || typeof keys.routingKey !== 'string') fail('vault_unreadable')
  return keys
}
// The library key fingerprint the service binds: SHA-256 over both raw keys, hex.
export const keyFingerprint = keys => createHash('sha256').update(Buffer.concat([b64(keys.encryptionKey, 32), b64(keys.routingKey, 32)])).digest('hex')

async function request (origin, method, path, { data, token } = {}) {
  let response
  try {
    response = await fetch(origin + path, { method, redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'x-dd-sync-version': '1', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data === undefined ? {} : { 'content-type': 'application/json' }) }, body: data === undefined ? undefined : JSON.stringify(data) })
  } catch { fail('offline') }
  let value
  try { value = await response.json() } catch { fail('invalid_response') }
  if (response.status !== 200) fail(typeof value?.code === 'string' && /^[a-z_]{1,64}$/.test(value.code) ? value.code : 'sign_in_failed', response.status)
  return value
}

/**
 * Signs this computer in with the account and returns the same value a protected enrollment
 * file holds. The first device makes the account key; an empty library gets its keys here.
 * A library from before password unlock must be unlocked once on the sync page first.
 */
export async function signInWithPassword ({ address, username, password, label }) {
  const origin = serviceOrigin(address); const name = validLabel(label); const user = validUsername(String(username ?? '').trim().toLowerCase())
  const { master, authenticator } = await signInSecrets(user, password)
  const answer = await request(origin, 'POST', '/v1/sign-in', { data: { protocol: 1, username: user, authenticator, label: name } })
  const credential = answer.credential; const token = `${credential?.deviceId}.${credential?.token}`
  try {
    return await finishSignIn(origin, token, master, credential, answer)
  } catch (error) {
    // The device exists but cannot sync: sign it out, so a failed attempt leaves no working credential.
    await request(origin, 'DELETE', '/v1/device', { token }).catch(() => {})
    throw error
  }
}

async function finishSignIn (origin, token, master, credential, answer) {
  let info = answer
  if (info.account?.mustChangePassword) fail('password_change_required')
  let accountKey
  if (info.account?.wrappedAccountKey) accountKey = unwrapAccountKey(master, info.account.id, info.account.wrappedAccountKey)
  else {
    const made = randomBytes(32)
    try {
      info = await request(origin, 'PUT', '/v1/account-key', { token, data: { protocol: 1, wrappedAccountKey: wrapAccountKey(master, info.account.id, made) } })
      accountKey = made
    } catch (error) {
      if (!(error instanceof SyncError) || error.code !== 'account_key_exists') throw error
      info = await request(origin, 'GET', '/v1/vault', { token })
      accountKey = unwrapAccountKey(master, info.account.id, info.account.wrappedAccountKey)
    }
  }
  const open = vault => {
    const keys = openVault(accountKey, credential.ownerId, vault.wrapped)
    if (keyFingerprint(keys) !== vault.fingerprint) fail('vault_unreadable')
    return keys
  }
  let keys
  if (info.vault) keys = open(info.vault)
  else if (!info.keyFingerprint && !info.hasRecords) {
    // A new, empty library: its keys are made here and stored sealed before anything syncs.
    const fresh = { encryptionKey: randomBytes(32).toString('base64url'), routingKey: randomBytes(32).toString('base64url') }
    try {
      await request(origin, 'PUT', '/v1/vault', { token, data: { protocol: 1, vault: { v: 1, fingerprint: keyFingerprint(fresh), wrapped: sealVault(accountKey, credential.ownerId, fresh) }, replaces: null } })
      keys = fresh
    } catch (error) {
      // Another device stored its vault first: use that one.
      if (!(error instanceof SyncError) || error.code !== 'vault_changed') throw error
      info = await request(origin, 'GET', '/v1/vault', { token })
      if (!info.vault) throw error
      keys = open(info.vault)
    }
  } else fail('library_needs_unlock')
  try {
    return validateConfig({ schema: 'drivedeck.media-sync.enrollment.v1', endpoint: origin + '/', credential, keys })
  } catch { fail('invalid_response') }
}

/** Where to create an account: the DriveDeck site on the same host as the sync service. */
export function registerUrl (address) {
  const url = new URL(serviceOrigin(address))
  return `${url.protocol}//${url.hostname}/register`
}
