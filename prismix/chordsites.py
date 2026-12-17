"""More places to find a song's chord sheet than Songsterr: amdm.ru (the biggest Russian-language collection) and Ultimate Guitar.

Like the Songsterr lookup this reads the page a person would open, only when the user's song needs it, once per track (the
result is cached beside the song). Each finder returns candidate sheets {site, url, artist, title, chords: [name, ...] in playing order};
`tabs.lookup` aligns them with the detected chords and keeps the one that fits best.
"""
from __future__ import annotations

import html
import json
import logging
import re
import urllib.parse
from difflib import SequenceMatcher

import httpx

log = logging.getLogger(__name__)

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
AMDM_SEARCH = "https://amdm.ru/search/?q={q}"
UG_SEARCH = "https://www.ultimate-guitar.com/search.php?search_type=title&value={q}"
MIN_TITLE = 0.6
MAX_PAGES = 3  # sheets fetched per site: the best-named ones


def _get(url: str, timeout: float = 15) -> str:
    r = httpx.get(url, headers={"User-Agent": UA, "Accept-Language": "ru,en;q=0.8"}, timeout=timeout, follow_redirects=True)
    r.raise_for_status()
    return r.text


def _ratio(a: str, b: str) -> float:
    return SequenceMatcher(None, a, b).ratio()


_TRANSLIT = dict(zip("абвгдезийклмнопрстуфыэ", "abvgdezziklmnoprstufye", strict=True)) | {
    "ё": "e", "ж": "zh", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "", "ь": "", "ю": "yu", "я": "ya"}


def _latin(s: str) -> str:
    return "".join(_TRANSLIT.get(ch, ch) for ch in s.casefold())


def _same_name(a: str, b: str) -> float:
    """How alike two artist names are, also when one is written in Cyrillic and the other in Latin letters."""
    return max(_ratio(a, b), _ratio(_latin(a), _latin(b)))


# ───────────────────────── amdm.ru ─────────────────────────

_AMDM_ROW = re.compile(
    r'<a href="https://amdm\.ru/akkordi/[^"]+/"[^>]*class="artist">([^<]+)</a>\s*[—-]\s*'
    r'<a href="(https://amdm\.ru/akkordi/[^/"]+/\d+/[^/"]+/)"[^>]*>([^<]+)</a>', re.S)


def amdm_results(page: str) -> list[dict]:
    """The songs a search page lists: [{artist, title, url}] in the site's order."""
    return [{"artist": html.unescape(a).strip(), "title": html.unescape(t).strip(), "url": u} for a, u, t in _AMDM_ROW.findall(page)]


def amdm_sheet(page: str, url: str) -> dict | None:
    """A song page -> {site, url, artist, title, chords}; None when it carries no chords."""
    block = re.search(r'<pre[^>]*itemprop="chordsBlock"[^>]*>(.*?)</pre>', page, re.S)
    names = [html.unescape(n) for n in re.findall(r'data-chord="([^"]+)"', block.group(1) if block else page)]
    if len(names) < 4:
        return None
    artist = re.search(r'itemprop="byArtist">([^<]+)<', page)
    title = re.search(r'itemprop="name">([^<]+)<', page)
    return {"site": "amdm", "url": url, "artist": html.unescape(artist.group(1)).strip() if artist else "",
            "title": html.unescape(title.group(1)).strip() if title else "", "chords": names}


# ───────────────────────── Ultimate Guitar ─────────────────────────

def _ug_store(page: str) -> dict:
    m = re.search(r'class="js-store" data-content="([^"]+)"', page)
    try:
        return json.loads(html.unescape(m.group(1)))["store"]["page"]["data"] if m else {}
    except (ValueError, KeyError, TypeError):
        return {}


def ug_results(page: str) -> list[dict]:
    """Chord pages a search lists: [{artist, title, url}] (guitar pro, tab and video results are left out)."""
    return [{"artist": r.get("artist_name") or "", "title": r.get("song_name") or "", "url": r["tab_url"]}
            for r in _ug_store(page).get("results") or [] if r.get("type") == "Chords" and r.get("tab_url")]


def ug_sheet(page: str, url: str) -> dict | None:
    data = _ug_store(page)
    tab = data.get("tab") or {}
    content = ((data.get("tab_view") or {}).get("wiki_tab") or {}).get("content") or ""
    names = re.findall(r"\[ch\]([^\[]+)\[/ch\]", content)
    if len(names) < 4:
        return None
    return {"site": "ultimate-guitar", "url": url, "artist": tab.get("artist_name") or "", "title": tab.get("song_name") or "", "chords": names}


# ───────────────────────── finding them ─────────────────────────

def _find(search_url: str, results, sheet, site: str, guesses: list[tuple[str, str]], norm) -> list[dict]:
    """Search each (artist, title) guess, keep the results whose title and artist fit, and read the best few."""
    seen: dict[str, tuple[float, dict]] = {}
    for artist, title in guesses:
        # "artist title" first; the sites' phrase search finds nothing for some Russian songs, so the title alone and the artist alone follow
        for q in dict.fromkeys([f"{artist} {title}".strip(), title, artist]):
            if not q:
                continue
            try:
                page = _get(search_url.format(q=urllib.parse.quote(q)))
            except httpx.HTTPError as e:
                log.info("%s search failed: %s", site, e)
                continue
            for r in results(page):
                t = _ratio(norm(r["title"]), title)
                a = _same_name(norm(r["artist"]), artist) if artist else 0.5
                # a name that cannot be compared (another spelling, a channel name) still passes on a near-exact title; the chords are checked afterwards
                if t >= MIN_TITLE and (a >= 0.5 or t >= 0.9) and r["url"] not in seen:
                    seen[r["url"]] = (t * 0.7 + a * 0.3, r)
            if seen:
                break
        if seen:
            break
    out = []
    for _, r in sorted(seen.values(), key=lambda x: -x[0])[:MAX_PAGES]:
        try:
            got = sheet(_get(r["url"]), r["url"])
        except httpx.HTTPError as e:
            log.info("%s page failed: %s", site, e)
            continue
        if got:
            out.append({**got, "artist": got["artist"] or r["artist"], "title": got["title"] or r["title"]})
    return out


def find_sheets(guesses: list[tuple[str, str]], norm) -> list[dict]:
    """Candidate sheets from every extra site for the (artist, title) readings of a song."""
    out = []
    out += _find(AMDM_SEARCH, amdm_results, amdm_sheet, "amdm", guesses, norm)
    out += _find(UG_SEARCH, ug_results, ug_sheet, "ultimate-guitar", guesses, norm)
    return out
