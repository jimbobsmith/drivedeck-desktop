# Keeping up with upstream FreeTube

`main` is the integrated fork line and `upstream/development` is a reference, so nothing here merges
by itself. The `Upstream sync` workflow (`.github/workflows/upstream-sync.yml`) checks every day at
06:17 UTC, and on demand from the Actions tab, for a newer upstream **release** (FreeTube betas count,
as the baseline is a beta) than the pin in `tools/upstream-sync/upstream.json`.

When there is one it:

1. merges the release commit into `upstream-sync/<tag>`. Conflicts in the paths listed in `keepOurs`
   (upstream workflows we removed, replaced icons, README) keep the fork's version, and a conflicting
   `pnpm-lock.yaml` is regenerated from the merged `package.json` with the pinned pnpm;
2. records the new pin in `upstream.json`;
3. opens a **draft** PR with the upstream change list and a merge checklist. The existing
   `DD Desktop` checks (lint, tests, packaging, isolated UI smoke) run on it.

If any other file conflicts (for example `package.json`, `src/main/index.js`) it opens an
`upstream-sync` issue listing them instead. A person (or a Claude thread) resolves those on the branch
from the reproduce command in the issue.

## Unreleased YouTube fixes

FreeTube releases rarely, so a YouTube playback or block fix can sit on upstream `development` for
weeks. The same daily run calls `tools/upstream-sync/youtube_fixes.py`, which lists upstream commits
after the pin that look like one: subjects about the bot check, captcha, IP blocks, PO tokens, SABR,
403/429 and the like; bumps of `youtubei.js`, `googlevideo` or `bgutils-js`; and fixes in the PO token
generator or the player code. It keeps one open `upstream-youtube-fix` issue with that list and
comments when a new one appears. It never merges anything.

Port what DD FreeTube needs now (for example on a branch from `main`, or run this workflow with the
commit as its target), then add the commit to `youtubeWatch.handled` in `upstream.json` with a short
note, so it drops off the list. A fix that can wait goes there too, noted as waiting for the release.
Once a release containing a commit is merged the pin moves past it and it drops out by itself. Check
the rules with `python3 -m unittest discover -s tools/upstream-sync -p 'test_*.py'` and see the
current list with `python3 tools/upstream-sync/youtube_fixes.py --dry-run`.

## Running it by hand

Run it by hand from Actions with an optional target: a tag, an upstream `development` commit for an
urgent YouTube fix, or empty for the newest release.

Merging the PR still needs maintainer authority and a real playback check: CI cannot prove that YouTube
plays. Keep the updated pin file in the merge so the next run knows where it stands.

One-time setup: add a fine-grained token as the repository secret `UPSTREAM_SYNC_TOKEN` (this repository;
Contents, Pull requests, Issues and Workflows, all read/write; Workflows is needed because a merge can
bring in upstream workflow files and GitHub rejects such a push without it), enable Actions to create pull
requests (Settings -> Actions -> General), and if the repository is a GitHub fork enable scheduled workflows
in the Actions tab.

## FreeTube v0.26.1-beta maintenance release

[Issue #58](https://github.com/jimbobsmith/drivedeck-desktop/issues/58) tracks
the [upstream maintenance release](https://github.com/FreeTubeApp/FreeTube/releases/tag/v0.26.1-beta)
at `2d14d62e9ed8c3f6cb5935fbbccdc1aaf147378c`. It covers frequent 403 errors,
player reloads and some Shorts missing channel information. The release branch
contains the fixes from development under different commit IDs, recorded in
`youtubeWatch.handled`. The only merge conflict was the upstream package
version. DD keeps its existing version, package name and lockfile.

A stream can return 403 for client reasons, even when the VPN connection is
healthy. Test the updated client with automatic switching off first, using
public content and an isolated profile. Check that ordinary playback and seeks
work, then compare behavior with the preferred setting. Record counts and
outcomes only. No provider response, playback URLs or address history belong
in evidence. See [#60](https://github.com/jimbobsmith/drivedeck-desktop/issues/60)
for the separate switch policy and recovery checks.
