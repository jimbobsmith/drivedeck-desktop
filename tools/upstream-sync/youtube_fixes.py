#!/usr/bin/env python3
"""Flag YouTube fixes on upstream's development branch that are not in a release yet.

FreeTube releases rarely, so a fix for playback or a YouTube block can wait weeks on
`development`. This lists the upstream commits after the fork's pin that look like such a fix
and keeps one open `upstream-youtube-fix` issue up to date with them, commenting when new ones
appear. It never merges anything: a person (or a Claude thread) ports what matters, then adds the
commit to `youtubeWatch.handled` in upstream.json so it stops being listed. Once a release that
contains the commit is merged, the pin moves past it and it drops out by itself.

  youtube_fixes.py             update the issue
  youtube_fixes.py --dry-run   print what would be listed, change nothing
"""
import argparse
import json
import os
import re
import subprocess
import sys

CONFIG = os.path.join(os.path.dirname(__file__), "upstream.json")
REMOTE = "upstream"
LABEL = "upstream-youtube-fix"
TITLE = "Unreleased upstream YouTube fixes"
MARK = "<!-- upstream-youtube-fix:"

# Where FreeTube talks to YouTube or plays its streams.
# (local.js also parses comments, posts and search, so it counts only through SUBJECT_WORDS.)
CORE_PATHS = (
    "src/main/poTokenGenerator.js",
    "src/renderer/helpers/player/",
    "src/renderer/components/ft-shaka-video-player/",
)
# The libraries that speak YouTube's protocols.
YOUTUBE_DEPS = ("youtubei.js", "googlevideo", "bgutils-js")
SUBJECT_WORDS = re.compile(
    r"captcha|\bbot\b|ip block|blocked|po ?tokens?\b|botguard|\bsabr\b|innertube|youtubei|googlevideo|bgutils"
    r"|playback|\b40[13]\b|\b429\b|unplayable|login.?required|age.?restrict|signature|\bn.?sig|decipher|throttl",
    re.IGNORECASE,
)
FIX_WORDS = re.compile(r"^(fix|hotfix|work ?around|handle|repair)|\bfix(es|ed)?\b", re.IGNORECASE)
SKIP = re.compile(r"^Translated using Weblate|^Bump the .* group|^Bump (?!(%s)\b)" % "|".join(map(re.escape, YOUTUBE_DEPS)))


def is_youtube_fix(subject, paths):
    """Whether an upstream commit looks like a YouTube playback or block fix."""
    if SKIP.search(subject):
        return False
    if subject.startswith("Bump "):
        return True  # only the YouTube libraries get past SKIP
    if SUBJECT_WORDS.search(subject):
        return True
    return bool(FIX_WORDS.search(subject)) and any(p.startswith(CORE_PATHS) for p in paths)


def git(*args, check=True):
    p = subprocess.run(["git", *args], text=True, capture_output=True)
    if check and p.returncode != 0:
        sys.exit(f"git {' '.join(args)} failed:\n{p.stderr}")
    return p.stdout.strip()


def gh(*args, check=True):
    p = subprocess.run(["gh", *args], text=True, capture_output=True)
    if check and p.returncode != 0:
        sys.exit(f"gh {' '.join(args)} failed:\n{p.stderr}")
    return p.stdout.strip()


def candidates(pin, ref, handled):
    out = git("log", "--no-merges", "--format=%x00%H%x09%cs%x09%s", "--name-only", f"{pin}..{ref}")
    found = []
    for chunk in out.split("\x00")[1:]:
        head, _, rest = chunk.partition("\n")
        sha, day, subject = head.split("\t", 2)
        paths = [p for p in rest.splitlines() if p]
        if any(sha.startswith(h) for h in handled):
            continue
        if is_youtube_fix(subject, paths):
            found.append({"sha": sha, "day": day, "subject": subject})
    found.reverse()  # oldest first
    return found


def issue_body(url, pin_label, items):
    web = url.removesuffix(".git")
    lines = [
        f"Upstream `development` has YouTube playback or block fixes that are not in a release after the fork's pin (`{pin_label}`).",
        "Port the ones DD FreeTube needs now, then add each handled commit to `youtubeWatch.handled` in"
        " `tools/upstream-sync/upstream.json` so it drops off this list. The rest arrive with the next upstream release"
        " through the Upstream sync pull request.",
        "",
    ]
    for it in items:
        lines.append(f"- [ ] [`{it['sha'][:8]}`]({web}/commit/{it['sha']}) {it['day']} {it['subject']}")
    lines += ["", "Kept up to date by `.github/workflows/upstream-sync.yml` (daily). Close this issue when the list is handled.",
              f"{MARK} {' '.join(it['sha'] for it in items)} -->"]
    return "\n".join(lines)


def empty_body(pin_label):
    return (f"No unreleased upstream YouTube fix is waiting after the fork's pin (`{pin_label}`): each one listed"
            " here was handled or arrived with a release. Close this issue; a new one opens when another fix lands.\n"
            f"{MARK} -->")


def listed(body):
    m = re.search(re.escape(MARK) + r"([^>]*)-->", body or "")
    return set(m.group(1).split()) if m else set()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    with open(CONFIG, encoding="utf-8") as f:
        cfg = json.load(f)
    up, pin = cfg["upstream"], cfg["pin"]
    handled = [h["commit"] for h in cfg.get("youtubeWatch", {}).get("handled", [])]

    if REMOTE not in git("remote").split():
        git("remote", "add", REMOTE, up["url"])
    git("fetch", "--quiet", REMOTE, up["branch"])
    items = candidates(pin["commit"], f"{REMOTE}/{up['branch']}", handled)
    pin_label = pin.get("tag") or pin["commit"][:8]

    print(f"{len(items)} unreleased upstream YouTube fix(es) after {pin_label}:")
    for it in items:
        print(f"  {it['sha'][:8]} {it['day']} {it['subject']}")
    if args.dry_run:
        return

    found = json.loads(gh("issue", "list", "--label", LABEL, "--state", "open", "--json", "number,body"))
    if not items:
        # An open issue stays for a person to close, but stops listing what is handled.
        if found and listed(found[0]["body"]):
            gh("issue", "edit", str(found[0]["number"]), "--body", empty_body(pin_label))
        return
    body = issue_body(up["url"], pin_label, items)
    if not found:
        gh("label", "create", LABEL, "--color", "d93f0b", "--description", "Unreleased upstream YouTube fix", check=False)
        gh("issue", "create", "--title", TITLE, "--label", LABEL, "--body", body)
        return
    issue = found[0]
    new = [it for it in items if it["sha"] not in listed(issue["body"])]
    if not new and listed(issue["body"]) == {it["sha"] for it in items}:
        return
    gh("issue", "edit", str(issue["number"]), "--body", body)
    if new:
        gh("issue", "comment", str(issue["number"]), "--body",
           "New upstream YouTube fix(es):\n" + "\n".join(f"- `{it['sha'][:8]}` {it['subject']}" for it in new))


if __name__ == "__main__":
    main()
