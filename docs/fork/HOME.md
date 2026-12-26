# Desktop Home and Watch layout

Refs #59. Fresh settings start on Home. To switch an existing profile, choose
Home under Settings → General Settings → Default Landing Page. No saved preference or library
migration is required.

The search field and profile stay in the top bar. The side rail includes Home,
Subscriptions, Playlists and History. The topic strip uses existing regional
Gaming, Sports and Podcasts feeds for the local backend. All mixes their results
without duplicate video IDs. The Invidious backend uses Popular. Hidden feeds
stay hidden, and choosing a chip only filters the cached items. Refresh fetches
the selected provider again. The feed is public and is not personalized.

Cards retain FreeTube's existing controls, history indicators and list setting.
The grid scales with window width. Watch keeps its sidebar above 1050 CSS pixels
when available, with optional theatre mode. Search, filters, profile switching,
sync and the media engine keep their existing implementations.

## Evidence and follow-up

Use Node 24 and pnpm 10 with the frozen lockfile. Run node --test
tests/home-feed.test.mjs, targeted ESLint and Stylelint, then pnpm run pack.
The offline Vue fixture exercised widths 480, 800, 1024, 1440 and 1920, one to
five columns and topic selection. A local unsigned Windows x64 build including
the separate playback changes in #61 and #62 opened Home using a fresh profile
at 800, 1024 and 1440 pixels with external web requests blocked and protocol
registration intercepted. The test ZIP retains the development version. The
packager was configured to never publish.

Check live discovery and Watch, keyboard navigation, the selected landing page
on a returning profile and recovery on a normal provider session before release.
