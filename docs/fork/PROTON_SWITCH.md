# Proton VPN switch on a YouTube block

When YouTube shows an explicit bot check, DD FreeTube can ask
the Proton API client (jimbobsmith/protonvpn-linux-ui) running on the same
computer for a Quick switch, wait until that client reports the new tunnel is
up, check reachability and retry the video where it stopped. The Proton client chooses the
server (its oldest last-connected favorite that is not the current one).
DD FreeTube never picks servers, holds Proton credentials, or changes Proton
settings.

## Setting

Settings > Proton VPN switching > "On a YouTube block":

- **Switch automatically** (default). The video area shows each step:
  switching, "Connected to CA#123. Checking the connection…", then the video
  reloads at the same position.
- **Ask me first.** The video area asks "Switch to another favorite Proton VPN
  server and continue the video?" with **Switch and continue** and **Not now**.
- **Do nothing.** The upstream error stays as it was.

The setting is device-local (not exported with settings). The section also
shows whether the Proton app was found and where it is connected, and offers
**Switch server now** only when a switch can start.

## When a switch can run

Only the local API playability response with status `LOGIN_REQUIRED` or
`UNPLAYABLE` and the explicit YouTube bot check is eligible. A generic sign-in
request, HTTP 403 and HTTP 429 do not identify a bad VPN address. For a direct
stream refusal the player offers **Reload video** at the same position without
a server change. On a rate limit, wait before retrying. Expired sessions,
proxied streams and the **Do nothing** mode keep their normal handling.

Automatic mode starts at most one switch per video and four total in a rolling
15 minutes across all windows. The app counts requests actually started, even
if the VPN fails to answer. A second window may join the same request but a
stale status reply cannot start another switch. Explicit manual switches remain
available.

A manual or SABR reload updates the timestamp once. A changed URL reloads via
the route watcher. A duplicate URL reloads in place. Navigating away invalidates
the previous video's pending requests.

## The Proton client's local request

| System | Request | Reply |
| --- | --- | --- |
| Windows | Named pipe `\\.\pipe\com.jimbobsmith.ProtonApi`, write `QuickSwitch` | One JSON object `{switched, server, message}` |
| Windows (status) | Same pipe, write `{"command":"status"}` | `{ok, message, state}`; `ok` is false without `--automation`, `state` is still the connection state |
| Linux | Session bus `com.jimbobsmith.ProtonApi`, object `/com/jimbobsmith/ProtonApi`, method `QuickSwitch` (through `busctl`, or `gdbus`) | `a{sv}` with `switched`, `server`, `message` |
| Linux (status) | `org.freedesktop.DBus.NameHasOwner` | Running or not; no server name |
| macOS | none | The feature is hidden in practice: the setting has no effect |

`switched` is true only when the new tunnel is up. The Proton client says the
reply can take a few minutes and that a caller timeout is not a result, so DD
FreeTube waits up to 10 minutes and then says "did not answer", not "failed".
After a switch it drops pooled connections and cached DNS answers and waits up
to 20 seconds for `https://www.youtube.com/generate_204` before reloading.
Only a direct HTTP 204 passes this check. An HTTP error ends it immediately.
Transport errors can retry within the deadline. A failed check leaves the
video paused with **Reload video** available. A tunnel reply records only the
VPN result. A 204 confirms connectivity, and only actual playback confirms
that the stream works.

Code: `src/main/proton-switch.mjs` (transports and the one-at-a-time switch),
`src/main/install-proton-switch.mjs` (IPC, network settle),
`src/renderer/helpers/proton-block.mjs` (what counts, limits, setting),
`src/renderer/components/ProtonSwitchPanel.vue`,
`src/renderer/components/ProtonSwitchSettings.vue`, and the Watch page.

## Fresh YouTube identity on the new address

After a switch, DD FreeTube forgets the YouTube identity the old address built
up, so YouTube cannot link the new address to the old one (`src/main/youtube-identity.mjs`):

- Removes cookies for YouTube and Google web domains (`youtube.com`,
  `googlevideo.com`, `google.com`, `ytimg.com`, `gstatic.com` and similar),
  puts back DD FreeTube's own `CONSENT`/`SOCS` cookies, clears cached pages and
  service worker state, and wipes the proof-of-origin (BotGuard) session.
- Tells the windows to drop their one long-lived Innertube session (search
  suggestions), which carries its own visitor id.
- Runs after connections and DNS are dropped and before the reachability
  check, so the first request on the new address is already clean.

What it does not touch: subscriptions, history, playlists, profiles and
settings, Proton settings, and anything outside the YouTube/Google domains.
There is nothing to sign out of: DD FreeTube has no YouTube sign-in, and it
already deletes the same cookies every time it quits. Every watch page, search
and playlist request already builds a new Innertube session (new visitor id),
and proof-of-origin tokens are made per video, so the reset only covers what
could have lingered. A failed clean-up is logged and never blocks the replay.

## YouTube identity history

Settings > YouTube identity history keeps, on this computer only, what
happened to the YouTube identity (`src/main/youtube-identity-log.mjs`,
`src/renderer/components/YoutubeIdentityHistory.vue`):

| Event | Recorded when | Holds |
| --- | --- | --- |
| Block | The explicit bot check (older versions also recorded stream errors) | Kind, video, server, address, time since the last switch, visitor hash |
| Switch | Every Quick switch DD FreeTube asked for, once however many windows waited | Result, automatic or asked by the user, from server/address, to server, how long it took, the Proton message |
| Reset | After each switch | Cookies removed, a hash of the old visitor id cookie, steps that failed |
| Token | A proof-of-origin token could not be made | Video, visitor hash, the error |
| Play | A video from this computer's own address played 3 seconds, once per load | Video, server, address, visitor hash, whether a proof-of-origin token was used and how long it took to make |

The address is the one YouTube itself wrote into its stream links (`ip=`), so
no third party is asked. The server is the Proton server of the last switch,
or what the Proton app reports in its status on Windows. If the address
changes without a switch (the VPN changed by hand), the server and switch time
are forgotten rather than guessed.

**Never stored:** visitor ids, tokens, cookie values. Only the first 8 hex
digits of a SHA-256 hash, enough to see that the visitor id changed. Every
event type has a fixed list of fields (`sanitize`), so nothing else can reach
the file. The file is `dd-youtube-identity-history.json` in the profile
folder, keeps the newest 500 events, and is not part of settings export or
media sync.

**Per-address record.** The table shows, for each address (or server when the
address is not known yet): plays, blocks, the share that worked, the median
time from a switch to the first block on that address, the last block, and a
verdict with its own symbol: ✓ Good (3 or more plays, never blocked), ▲
Blocked before, ✕ Blocked in the last day (and nothing played since), ○ Not
enough plays.

**"IP reputation".** YouTube publishes no reputation for addresses and there
is no public way to ask whether it blocks one. Generic reputation services
only say "VPN / data centre", which is true of every Proton server and tells
nothing about YouTube. This record is the practical answer: which servers and
addresses YouTube blocks, and how quickly after a switch.

**Copy history** puts the whole record on the clipboard as text. **Clear
history** asks first.

**Next: tell the Proton app.** A paste-ready request asks the Proton API
Clients project for a current-server query (with the exit address) on every
platform and a `report` request, so players can say "YouTube blocked this
server" and Quick switch ranks it lower. DD FreeTube will send reports only to
a Proton app that lists `report` in its capabilities.

## Testing without a VPN

`tools/fork/proton-mock.mjs` serves the Windows pipe protocol on any path, with
scenarios `ok`, `fail`, `no-favorites`, `one-favorite`, `never`, `flaky`:

```sh
node tools/fork/proton-mock.mjs --path /tmp/dd-proton.sock --scenario ok --delay 4000
DD_PROTON_CONTROL=pipe:/tmp/dd-proton.sock pnpm run dev
```

On Windows use a pipe path such as `\\.\pipe\dd-proton-mock`.

- `pnpm run test:proton-switch`: unit tests against the mock (real sockets on
  Linux, real named pipes on the Windows CI runner) and fake `busctl`/`gdbus`.
- `node tools/fork/proton-switch-e2e.cjs <fresh-dir>` (Linux, after
  `pnpm run pack`, Playwright installed): starts the real app with a fresh
  profile against the mock and checks Settings, an automatic switch with
  replay at the same second, Ask first, and the "not running" state, saving a
  screenshot per step. A YouTube block cannot be produced on purpose, so it
  calls the Watch page's block handler, the same one the bot check and stream
  errors call. It ends on the YouTube identity history and checks that it
  recorded the 3 blocks, 3 switches and 3 resets, with no raw visitor id.

Not proven by these: a real YouTube block, the real Proton client's reply, and
real playback after a real switch. Those need a device check.

## Regression checks for #60

Run the Proton switch test suite with Node 24. The tests use a local mock,
an in-memory router, stubbed playback and provider modules, and a simulated
clock. They cover concurrent requests, stale replies, network refusal, timeouts,
manual retries and duplicate reloads. They never change the real VPN.

Field validation remains open. With the upstream playback hotfix installed,
check ordinary viewing and one manual retry. Record the error class, automatic
request count, readiness outcome and whether the video reaches playback.
Keep addresses, session IDs, raw URLs, profile data and credentials private.
