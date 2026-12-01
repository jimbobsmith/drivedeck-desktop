# FreeTube / PipePipe personal media sync (#4)

The initial subscription/resume slice below is integrated. Expanded playlists/history are documented in [LIBRARY_V2.md](LIBRARY_V2.md). The separately opted-in [profile v3 candidate](PROFILES_V3.md) adds actual FreeTube named/color subscription subsets and independent membership records (desktop #12, platform #43, Player #32). Installing a new build does not enable profile sync. Current browser library editing is unavailable after the owner profile barrier is raised; account/enrollment/export remain usable. Compatible service and both native builds must be integrated/released before personal-library opt-in.

The maintainer approved platform PR #28 and proceeding with actual app integration on 2026-10-19. Platform main contains `a032d084b23aacdf5a503e343e034ea8acade6b2`; this branch starts from desktop main `89ea7a21dcc42068279cd5c2a033eaeca59bf0cf`. This accepts the local integration direction, not an independent security audit or hosted-production readiness. Android application work is player #17; service/contract work stays on platform #27 and parent drivedeckg#244.

## Behavior

Settings → Personal media sync is optional. Sign in with a one-time code from the portal (or import a protected per-device enrollment file). Signing in with a code also turns on playlists/Watch Later/history and profile sync, and the app then syncs automatically in the background (see below); **Sync now** stays available. The initial shared records are canonical YouTube channel IDs and integer-millisecond resume positions. FreeTube's allChannels library and history.watchProgress seconds retain their existing storage/UI and player; no new media engine or extraction service is involved. Subscribe/unsubscribe and saved progress changes are captured from the real main-process datastore paths, including bulk/import paths. Unsupported identities remain local. Named profiles are independently synchronized only after separate profile v3 confirmation; global channel removal also removes it from their subsets, matching FreeTube's library invariant.

Both directions support deletions and a deliberate lower resume position. A conflict retains the local version until the user explicitly chooses this device's or the service's versions for **all** current conflicts, except resume positions (#31): a resume conflict means two devices played the same video between syncs, and the checkpoint made on this device is re-sent on top of the newer remote revision in the same run, so the device used last wins and automatic sync does not stop. No clock/max-position merge picks a winner. Sync does not command playback; the existing player reads stored resume on a later normal open. FreeTube's history-saving preferences still govern whether it uses progress. The player reads startTime only on load; this adapter does not change that code.

Titles, thumbnails, provider cookies/credentials, stream URLs, local stream UIDs, device paths/volume/output settings and queues never enter portable records. A previously unknown subscription initially shows its channel ID; a new resume row is labeled `Synced resume: <ID>` with a zero history timestamp, not a claim of a new local watch. Existing metadata stays intact; ordinary client-side channel/video loading can fill details. Deleting a synced resume unsets progress without deleting unrelated history metadata. Full watch-history sync is outside this slice.

## Sign in with a code (#19)

The usual way to connect is **Sign in with a code**. In the sync portal select **Connect a device**, then enter the service address and the one-time code in Settings → Personal media sync, and name this device. The main process derives a lookup ID, a proof and a wrap key from the code (HKDF-SHA-256, `media-sync.v1/…`), sends only the lookup ID, proof and device name to `POST /v1/connect`, and unwraps the library keys it receives. The result is stored exactly like an imported enrollment file, through Electron safeStorage; keys and tokens never reach the renderer. Only HTTPS service addresses are accepted, plus literal loopback HTTP for local tests, and redirects are refused. Codes work once and expire after 10 minutes. The format and limits are defined in [platform connect codes](https://github.com/jimbobsmith/drivedeck-platform/blob/main/docs/media-sync/CONNECT_CODES.md) (platform #53); `tools/fork/fixtures/connect-code-vector.json` is the shared vector and `tools/fork/media-sync-connect.test.mjs` checks it. The protected file import below remains as **Use a protected enrollment file instead**.

## Enrollment and recovery

Library keys stay on owner/client machines, separate from per-device bearer credentials. The offline tool creates one protected recovery file for an owner, then creates a separately credentialed bundle for each device from that recovery. Do not generate multiple unrelated key sets for the same existing library. Key compromise uses a new owner/library namespace and fresh recovery keys; migrate verified local data and retire the old namespace. Revoking a token alone cannot revoke an offline copy of shared keys.

Protected bundles use the interoperability format documented in [platform enrollment design](https://github.com/jimbobsmith/drivedeck-platform/blob/main/docs/media-sync/APP_INTEGRATION.md): PBKDF2-HMAC-SHA256 (600,000 iterations, random 16-byte salt, 256-bit key), AES-256-GCM (random 12-byte nonce, appended 16-byte tag), canonical unpadded base64url and schema-string AAD. Passphrases are 12..128 printable ASCII characters so Android/Node encodings agree; choose a strong private passphrase. The iteration count is a pinned format parameter, not an audited password-strength claim. Wrong password, tampering, altered KDF parameters and malformed bundles fail closed. No passphrase or library key is sent to the server.

Using the platform CLI, first initialize an owner and enroll two separate device credentials into new private files. On your owner-controlled machine, create a private passphrase file through your editor (avoid console arguments/history), then run from this desktop repository:

```text
node tools/fork/media-sync-enrollment.mjs create-recovery OWNER_JSON NEW_RECOVERY_JSON PRIVATE_PASSPHRASE_FILE
node tools/fork/media-sync-enrollment.mjs enroll RECOVERY_JSON DESKTOP_CREDENTIAL_JSON https://your-reviewed-host.example NEW_DESKTOP_BUNDLE_JSON PRIVATE_PASSPHRASE_FILE
node tools/fork/media-sync-enrollment.mjs enroll RECOVERY_JSON ANDROID_CREDENTIAL_JSON https://your-reviewed-host.example NEW_ANDROID_BUNDLE_JSON PRIVATE_PASSPHRASE_FILE
```

The service is still loopback-only; the HTTPS hostname above is a placeholder for a separately approved deployment, not a live host. For local validation both bundles use `http://127.0.0.1:8789`, and an explicitly selected emulator uses `adb reverse`. Trailing newlines in the passphrase file are trimmed; do not rely on trailing whitespace. Files are never overwritten. Keep protected recovery offline, keep passphrase/credential files private and remove disposable plaintext copies when no longer needed. A lost recovery file plus lost client keys cannot be recovered by the server. Restoring an old server backup rotates its generation and pauses uploads; automatic resnapshot/reconciliation remains a later gate. Do not erase a pending outbox merely to bypass that pause.

The desktop importer opens a native file chooser and accepts the passphrase in a masked field. Main-process code decrypts/validates the bundle and stores secrets with Electron safeStorage; keys/tokens never reach the renderer or ordinary settings export. Linux `basic_text`/unavailable secret stores fail closed. Windows DPAPI protects against other OS users, not other processes running as the same user. These OS-provider limits follow [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage). No portable secret file is silently imported on startup. Disconnect explicitly forgets local enrollment/sync state while retaining the normal FreeTube library. Server revocation is a separate operator action.

## Durability and compatibility

The vendored protocol/client code is fork-owned AGPL code derived from the owner's platform issue #27; no runtime checkout/service package is imported. A follow-up reference-client fix freezes causal base revisions at edit time and chains later local edits only to acknowledgements of their predecessor. Pulling before upload cannot silently rebase an offline rewind. Network timeouts preserve the exact wire request. The server wire protocol remains v1, compatible with integrated PR #28; the follow-up platform PR changes reference-client behavior, not deployed endpoints.

FreeTube uses separate NeDB files, so this is **not** a cross-file atomic transaction claim. A SQLite write-ahead projection journal commits remote state/cursor first, then idempotently applies NeDB writes under the same local-write gate. Pending projections replay on subsequent app reads/writes/sync. If a crash is followed by a different local edit, recovery preserves it as an intent with the old causal base rather than overwriting or falsely acknowledging a remote change. Snapshot/baseline and outbox batches commit together. Local source files remain durable if optional capture fails; a later scan retries. The only background network activity is the automatic sync scheduler below. Room on Android uses one transaction instead.

Existing service bounds remain: 1,000 pending intents, 5,000 server records, 10,000 changes, 20,000 receipts, 100/page and 16 enrolled devices per owner. There is no pruning/compaction scheduler. A large initial library can hit the outbox/storage limit and must fail visibly; this first slice does not silently truncate. Prototype fixture state is not a promised production migration path; normal app NeDB files are preserved, and sync metadata uses its own new files. Personal installs still need the separate identity/upgrade/distribution review; validation uses isolated profiles, never an existing upstream FreeTube profile.

## Repeat validation

Use the unchanged Node 24 / pnpm 10 frozen baseline toolchain. `pnpm run lint`, `pnpm run lint:media-sync`, `pnpm run test:media-sync` and `pnpm run pack` cover the product source. To create an unsigned unpacked Windows artifact with the existing upstream packaging configuration:

```text
pnpm exec electron-builder --config _scripts/ebuilder.config.mjs --dir --win --x64 --publish never
```

Do not invoke electron-builder without that configuration: its default excludes the expected application entry and fails. No installer or release is run/published.

For the original emulator cross-client evidence, build/install only the Test APK and instrumentation APK on a named `DD_Player_Foundation_API36` emulator. By default the harness rejects physical devices and any other AVD; the separately authorized fresh-phone entry point is documented below. It touches the Test app's sync state and only its synthetic channel/checkpoint rows; never run it on a personal profile. From this repository, after explicitly installing the matching Android Test builds:

```text
node tools/fork/setup-media-sync-validation.mjs PLATFORM_CHECKOUT D:/tmp/dd/NEW_ENROLLMENT_DIRECTORY
node tools/fork/validate-media-sync.cjs build/win-unpacked/FreeTube.exe D:/tmp/dd/NEW_EVIDENCE_DIRECTORY D:/tmp/dd/NEW_ENROLLMENT_DIRECTORY PLATFORM_CHECKOUT ADB_EXECUTABLE emulator-5580
```

The harness uses the actual packaged executable, native protected import/OS vault, production renderer IPC and real Android default Room database/Keystore. The only desktop UI stub selects the synthetic enrollment file in the native chooser; sandbox flags are untouched, and OS protocol registration is suppressed for this test process as in baseline validation. The actual UI import and Sync now controls are exercised. It tests bidirectional subscription/resume, removal/rewind, both clients offline, Android process-stop retry, explicit concurrent-resume resolution, real 901→902 Room migration and Android settings in portrait/landscape. Raw profiles/DBs/credentials/logs/screenshots stay in private scratch; portable allowlisted evidence is recorded separately. This is app metadata evidence, not a new A/V, speaker or provider playback qualification.


## Physical-phone follow-up

Approved PR #5 is integrated into main at c3892fc0bb1fd8231b734a85be710660b34154b0;
player #18 and platform #29 are also merged. The authorized fresh-phone Test
install now passes actual cross-client subscription/resume, remove/re-add,
rewind, offline/process-stop recovery, explicit conflict, native enrollment/
Sync now and disconnect checks. See [PHONE_VALIDATION.md](PHONE_VALIDATION.md)
and [phone-evidence.json](phone-evidence.json) for the guarded helper, exact
scope and remaining provider/hosting gates. The Test app is left disconnected;
the normal synthetic library remains local. An existing personal app/profile
is never reset by the fresh-phone helper.

For an explicitly approved fresh physical tablet, use the same guarded helper
with --approved-fresh-tablet, a separate enrollment/evidence directory and the
matching ARM64 Test APKs. Both approval flags preserve existing-package refusal;
the raw report identifies phone versus tablet. Obtain a device handoff from any
other active device-testing chat before installing/launching. The historical
MediaSyncPhoneValidationTest class supports physical ARM64 tablets on API29+;
the product's sync minimum remains Android26. The Fire API30 import compatibility
fix and successful display-hardware proof are tracked in player #17 / PR #19.
The coordinated Fire/API30 run passes all eleven invocations (six methods).
See [TABLET_VALIDATION.md](TABLET_VALIDATION.md) and
[tablet-evidence.json](tablet-evidence.json). DD Home was restored and handed
back to the Spotify chat; standalone metadata proof does not qualify embedded
DD playback/control or three-device simultaneous convergence.

## Expanded library follow-up

Playlists, Watch Later and latest per-video watch history are an explicit opt-in follow-up; see [library v2 contract](LIBRARY_V2.md). Existing subscription/resume enrollment does not silently enable the new data.

## Automatic sync (issue: automatic two-way sync)

`src/main/media-sync/auto-sync.mjs` schedules `AppSync.sync()` in the main process: once shortly after start, then every two minutes, and 15 seconds after a local change is captured. Offline or failed runs back off (doubling, capped at 30 minutes). Returning to the window pulls about 2 seconds later, unless a run started in the last 30 seconds, sync is paused or it is backing off. A conflict (other than a resume position, which resolves itself) or a restored service pauses it until you act (resolve conflicts or choose Sync now).

So another device can continue a video from here, the watch page saves the position on pause and every two minutes while playing, besides the upstream saves when leaving the page, closing the window and at the end (#31). The upstream history and watch-progress settings still decide whether anything is saved. Settings shows a single **Pause automatic sync** / **Resume automatic sync** button (only the valid one) and the last sync time. The setting is per enrollment and defaults to on. It never plays media and never runs without an enrollment.

## Titles for synced items

Synced records carry only IDs, so a video that arrives from another device first appears as `Synced video: <id>` and a channel shows its ID. Nothing about this changes the sync protocol or sends anything to the sync service. After each completed sync, `src/main/media-sync/hydrate.mjs` fills in up to 20 such history titles (and the channel name) from YouTube's public oEmbed endpoint, from the main process, only while the backend preference is not Invidious. Only rows that still hold their placeholder title are written, so a local edit is never overwritten. Channels with only an ID as name, or no picture, are filled in (up to 25 per visit) when the Subscribed Channels page opens, using the existing local/Invidious channel lookup. Failures are ignored and retried on a later sync or visit.

## Real-size libraries, personal lists and the account (#224)

Before this, a real FreeTube library could not finish its first sync: every history row produced a resume record (most at 0 seconds), the outbox stopped at 1,000 changes and the service at 5,000 records. Since platform #224 and this change:

- **History window.** The newest 2,000 watched videos are offered (`HISTORY_WINDOW` in `app-sync.mjs`), with their resume positions when the position is above 0. A video that falls out of the window is not removed anywhere; one already shared stays shared, and everything other devices share is received regardless of age. Deleting a shared video, or rewinding one to the start, still reaches the other devices.
- **Throughput.** The outbox holds 20,000 changes. New changes are sealed and saved together before sending (one save, not one per record), and acknowledged writes are saved in batches of 50 or every second; a crash before a batch is saved resends the same mutation IDs and bytes, which the service answers from its receipts. A change that follows an unsent change to the same record is sealed once that one is acknowledged. A received search older than this device's keeps the newer time and sends it back, like history. Pending entries carry their record key. Only received records that differ from what this device last captured are projected, with one history read per pass. A 6,000-video synthetic library (2,601 records) finishes its first sync in about 20 seconds against a local service and a sync with nothing new takes under a second (`tools/fork/large-library.test.mjs`, needs `DD_PLATFORM_DIR`).
- **Rate limit.** A 429 from the service is not an outage: sync reports `sync_rate_limited` and automatic sync continues a minute later.
- **Personal lists (version 4).** Search history (newest 200, latest time per search text; not stored here when "Remember search history" is off), hidden channels by ID or name and blocked title words (Distraction settings) sync with `x-dd-sync-lists: 1`. They switch on with the library as soon as the service answers `GET /v1/account`, so an older service is never sent records it cannot accept. Conflicts on these entries resolve automatically: the last device wins, a search keeps its newest time. See [platform LISTS_V4](https://github.com/jimbobsmith/drivedeck-platform/blob/main/docs/media-sync/LISTS_V4.md).
- **Account.** Settings > Personal media sync shows "Signed in as …" and this computer's device name, from `GET /v1/account` (checked at most every six hours).

Evidence: `tools/fork/media-sync-lists.test.mjs` (real NeDB handlers) and `tools/fork/large-library.test.mjs` against the platform service.
