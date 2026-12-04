import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { keyFingerprint, openVault, registerUrl, sealVault, signInSecrets, signInWithPassword, unwrapAccountKey, vaultKey, wrapAccountKey } from '../../src/main/media-sync/sign-in.mjs';
// Same vector as drivedeck-platform services/accounts/fixtures/sign-in-vector.json (#242).
const vector = JSON.parse(readFileSync(new URL('./fixtures/sign-in-vector.json', import.meta.url), 'utf8'));
const b = value => Buffer.from(value, 'base64url');

test('the platform sign-in vector derives, wraps and seals identically in the desktop main process', async () => {
  const { master, authenticator } = await signInSecrets(vector.username, vector.password);
  assert.equal(master.toString('base64url'), vector.masterKey);
  assert.equal(authenticator, vector.authenticator);
  assert.equal(wrapAccountKey(master, vector.userId, b(vector.accountKey), Buffer.from(vector.nonce, 'hex')), vector.wrappedAccountKey);
  assert.equal(unwrapAccountKey(master, vector.userId, vector.wrappedAccountKey).toString('base64url'), vector.accountKey);
  const media = vector.services['media-sync'];
  assert.equal(vaultKey(b(vector.accountKey)).toString('base64url'), media.vaultKey);
  const keys = JSON.parse(media.plaintext);
  assert.equal(sealVault(b(vector.accountKey), media.ownerId, keys, Buffer.from(media.nonce, 'hex')), media.vault);
  assert.deepEqual(openVault(b(vector.accountKey), media.ownerId, media.vault), keys);
  assert.throws(() => openVault(b(vector.accountKey), randomUUID(), media.vault), { code: 'vault_unreadable' });
  assert.throws(() => unwrapAccountKey(master, randomUUID(), vector.wrappedAccountKey), { code: 'account_key_unreadable' });
});

test('the create-account link goes to the DriveDeck site on the sync service host', () => {
  assert.equal(registerUrl('https://deathstar.example.ts.net:8443/'), 'https://deathstar.example.ts.net/register');
  assert.throws(() => registerUrl('http://192.168.1.10:8443'));
});

// A small stand-in for the platform's /v1/sign-in, /v1/account-key and /v1/vault (#246).
async function fakeService (t, { password = 'sam long password', scheme = 'prehash', mustChange = false, hasRecords = false, keyFingerprint: bound = null, beforeVaultPut = null } = {}) {
  const state = { userId: randomUUID(), ownerId: randomUUID(), wrappedAccountKey: null, vault: null, devices: [], signedOut: [], keyFingerprint: bound, calls: [] };
  const { authenticator } = await signInSecrets('sam', password);
  const server = createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; }); req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : undefined; state.calls.push([req.method, req.url, body]);
      const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const info = () => ({ protocol: 1, account: { id: state.userId, scheme, mustChangePassword: mustChange, wrappedAccountKey: state.wrappedAccountKey }, keyFingerprint: state.keyFingerprint, vault: state.vault, hasRecords });
      if (req.headers['x-dd-sync-version'] !== '1') return send(409, { code: 'unsupported_protocol' });
      if (req.url === '/v1/sign-in') {
        assert.deepEqual(Object.keys(body).sort(), ['authenticator', 'label', 'protocol', 'username']);
        if (scheme === 'legacy') return send(409, { code: 'legacy_password' });
        if (body.authenticator !== authenticator) return send(401, { code: 'invalid_credentials' });
        const credential = { protocol: 1, ownerId: state.ownerId, deviceId: randomUUID(), token: randomBytes(32).toString('base64url'), serverGeneration: randomUUID() };
        state.devices.push(credential.deviceId);
        return send(200, { ...info(), credential });
      }
      if (!/^Bearer [0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(req.headers.authorization ?? '')) return send(401, { code: 'unauthorized' });
      if (req.url === '/v1/account-key' && req.method === 'PUT') { if (state.wrappedAccountKey) return send(409, { code: 'account_key_exists' }); state.wrappedAccountKey = body.wrappedAccountKey; return send(200, info()); }
      if (req.url === '/v1/vault' && req.method === 'GET') return send(200, info());
      if (req.url === '/v1/device' && req.method === 'DELETE') { state.signedOut.push(req.headers.authorization.slice(7, 43)); return send(200, { protocol: 1, result: 'signed_out' }); }
      if (req.url === '/v1/vault' && req.method === 'PUT') {
        const early = await beforeVaultPut?.(state); if (early) return send(...early);
        if ((state.vault?.wrapped ?? null) !== body.replaces) return send(409, { code: 'vault_changed' });
        if (state.keyFingerprint && state.keyFingerprint !== body.vault.fingerprint) return send(409, { code: 'library_key_mismatch' });
        state.keyFingerprint = body.vault.fingerprint; state.vault = body.vault; return send(200, info());
      }
      send(404, { code: 'not_found' });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { state, address: `http://127.0.0.1:${server.address().port}` };
}

test('the first computer makes the account key and the library keys; the next one opens them with the password alone', async t => {
  const { state, address } = await fakeService(t);
  const first = await signInWithPassword({ address, username: 'Sam ', password: 'sam long password', label: 'Desktop' });
  assert.equal(first.schema, 'drivedeck.media-sync.enrollment.v1');
  assert.equal(first.credential.ownerId, state.ownerId);
  // Only the authenticator ever left: no request carries the password.
  assert.ok(state.calls.every(([, , body]) => !JSON.stringify(body ?? {}).includes('sam long password')));
  assert.ok(state.wrappedAccountKey && state.vault);
  assert.equal(state.keyFingerprint, keyFingerprint(first.keys));
  const second = await signInWithPassword({ address, username: 'sam', password: 'sam long password', label: 'Laptop' });
  assert.deepEqual(second.keys, first.keys);
  assert.equal(state.devices.length, 2); assert.deepEqual(state.signedOut, []);
  await assert.rejects(signInWithPassword({ address, username: 'sam', password: 'not the password', label: 'X' }), { code: 'invalid_credentials' });
});

test('sign-in explains what to do for an old account, a temporary password, or a library from before', async t => {
  await assert.rejects(signInWithPassword({ address: (await fakeService(t, { scheme: 'legacy' })).address, username: 'sam', password: 'sam long password', label: 'Desktop' }), { code: 'legacy_password' });
  await assert.rejects(signInWithPassword({ address: (await fakeService(t, { mustChange: true })).address, username: 'sam', password: 'sam long password', label: 'Desktop' }), { code: 'password_change_required' });
  const old = await fakeService(t, { hasRecords: true, keyFingerprint: 'ab'.repeat(32) });
  await assert.rejects(signInWithPassword({ address: old.address, username: 'sam', password: 'sam long password', label: 'Desktop' }), { code: 'library_needs_unlock' });
  assert.equal(old.state.vault, null, 'nothing is stored for a library this computer cannot open');
});

test('a sign-in that fails after the device was made signs that device out', async t => {
  const dropped = await fakeService(t, { beforeVaultPut: () => [503, { code: 'unavailable' }] });
  await assert.rejects(signInWithPassword({ address: dropped.address, username: 'sam', password: 'sam long password', label: 'Desktop' }), { code: 'unavailable' });
  assert.deepEqual(dropped.state.signedOut, dropped.state.devices);
  const temporary = await fakeService(t, { mustChange: true });
  await assert.rejects(signInWithPassword({ address: temporary.address, username: 'sam', password: 'sam long password', label: 'Desktop' }), { code: 'password_change_required' });
  assert.deepEqual(temporary.state.signedOut, temporary.state.devices);
});

test('two computers signing in to a new library at once end up with the same keys', async t => {
  let winner = null
  const { state, address } = await fakeService(t, {
    // Just before this computer stores its vault, another one with the same account key stores its own.
    beforeVaultPut: async s => {
      if (winner) return null
      const { master } = await signInSecrets('sam', 'sam long password')
      const accountKey = unwrapAccountKey(master, s.userId, s.wrappedAccountKey)
      winner = { encryptionKey: randomBytes(32).toString('base64url'), routingKey: randomBytes(32).toString('base64url') }
      s.vault = { v: 1, fingerprint: keyFingerprint(winner), wrapped: sealVault(accountKey, s.ownerId, winner) }; s.keyFingerprint = s.vault.fingerprint
      return null
    }
  })
  const config = await signInWithPassword({ address, username: 'sam', password: 'sam long password', label: 'Desktop' })
  assert.deepEqual(config.keys, winner)
  assert.deepEqual(state.signedOut, [])
  assert.ok(state.calls.some(([method, url]) => method === 'GET' && url === '/v1/vault'))
})
