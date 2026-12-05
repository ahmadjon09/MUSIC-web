"""Text helpers shared by the parser, the merge and multi-signal search ranking."""

from __future__ import annotations

import math
import re
import unicodedata
from typing import Any

_SPACE = re.compile(r"\s+")
_ZERO_WIDTH = re.compile("[\u200b-\u200f\u2060\ufeff]")
_TLD = r"(?:net|com|org|ru|uz|io|me|fm|to|info|biz|cc|su|kz|ua|by|pro|xyz)"
# "(site.net)", "[ site.ru ]", "_(Site.net)" and "- site.com" tails that download
# sites append to file and track names. Matched on shape, never on a name: a
# bracketed token that looks like a host name (letters, dots, no spaces), unless
# it starts like a credit ("feat.", "ft.", "prod.").
_WATERMARK = re.compile(
    r"[\s_\-–—]*[\(\[]\s*(?!(?:feat|ft|prod|vs|pt|vol|no|op)\.)(?:www\.)?[\w\-]+(?:\.[\w\-]+)+\s*[\)\]]"
    rf"|[\s_\-–—]+(?:www\.)?[\w\-]+\.{_TLD}\s*$",
    re.IGNORECASE,
)
_BRACKETS = re.compile(r"[\(\[\{][^\)\]\}]*[\)\]\}]")
_FEAT = re.compile(r"\b(?:feat|ft|featuring|prod|при уч|при участии)\b\.?.*$", re.IGNORECASE)
_NON_WORD = re.compile(r"[^\w]+", re.UNICODE)
_APOSTROPHES = str.maketrans({c: "'" for c in "ʻʼ‘’`ʹ´"})
_CYRILLIC_TO_LATIN = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j", "з": "z",
    "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r",
    "с": "s", "т": "t", "у": "u", "ф": "f", "х": "x", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sh",
    "ъ": "'", "ы": "i", "ь": "", "э": "e", "ю": "yu", "я": "ya", "ў": "o'", "қ": "q", "ғ": "g'", "ҳ": "h",
}
_NOISE_WORDS = frozenset({
    "official", "video", "audio", "clip", "klip", "music", "mp3", "hq", "hd",
    "lyrics", "lyric", "visualizer", "premiere", "premyera",
})


def clean(text: str | None) -> str:
    """Collapse whitespace, drop invisible characters and site watermarks."""
    if not text:
        return ""
    value = _ZERO_WIDTH.sub("", text)
    value = _WATERMARK.sub("", value)
    return _SPACE.sub(" ", value).strip(" \t\r\n-–—_|")


def fold(text: str) -> str:
    """Lower-case and strip accents; keeps Cyrillic and other scripts intact."""
    decomposed = unicodedata.normalize("NFKD", text.translate(_APOSTROPHES).casefold())
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def latin_fold(text: str) -> str:
    """Transliterate Cyrillic/Uzbek letters to Latin and normalise phonetic equivalents."""
    # Lowercase BEFORE NFKD so Cyrillic composed letters like 'ў', 'ё', 'й' stay intact for mapping
    pre = text.translate(_APOSTROPHES).casefold()
    translit = "".join(_CYRILLIC_TO_LATIN.get(ch, ch) for ch in pre)
    decomposed = unicodedata.normalize("NFKD", translit)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    # Uzbek/Russian Latin phonetic equivalence: kh -> x (Shokhrukh == Shoxrux)
    return stripped.replace("'", "").replace("kh", "x")


def tokens(text: str) -> list[str]:
    return [t for t in _NON_WORD.split(fold(text)) if t]


def search_tokens(text: str) -> list[str]:
    """Tokens normalised across Latin/Cyrillic and Uzbek apostrophe spellings."""
    return [t for t in _NON_WORD.split(latin_fold(text)) if t]


def norm_key(artist: str, title: str) -> str:
    """Identity of a recording across sources: ignores case, accents, brackets,
    "feat." tails and punctuation, so two uploads of one song collapse to one."""

    def part(value: str) -> str:
        stripped = _BRACKETS.sub(" ", value)
        stripped = _FEAT.sub("", stripped)
        return " ".join(tokens(stripped))

    return f"{part(artist)}|{part(title)}"


def similarity(a: str, b: str) -> float:
    """Token overlap in [0, 1] (Jaccard on folded word sets)."""
    left, right = set(tokens(a)), set(tokens(b))
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


def match_score(want_artist: str, want_title: str, have_artist: str, have_title: str) -> float:
    """How well a candidate matches a recognised song; title weighs more."""
    title = similarity(_BRACKETS.sub(" ", want_title), _BRACKETS.sub(" ", have_title))
    artist = similarity(want_artist, have_artist)
    # The candidate title often carries the artist ("Artist - Song"); give that credit.
    if want_artist and set(tokens(want_artist)) & set(tokens(have_title)):
        artist = max(artist, 0.6)
    return 0.65 * title + 0.35 * artist


def slugify(text: str, limit: int = 60) -> str:
    value = unicodedata.normalize("NFKD", text.lower())
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    value = re.sub(r"[^a-z0-9]+", "-", value).strip("-")
    return value[:limit]


# --------------------------------------------------------------------------- #
# multi-signal search relevance scoring
# --------------------------------------------------------------------------- #
def _token_match_strength(q_tok: str, field_tokens: list[str]) -> float:
    """Best match of a single query token against a field's tokens in [0, 1]."""
    if not q_tok or not field_tokens:
        return 0.0
    best = 0.0
    for f_tok in field_tokens:
        if q_tok == f_tok:
            return 1.0
        if len(q_tok) >= 2 and f_tok.startswith(q_tok):
            ratio = min(1.0, len(q_tok) / max(len(f_tok), 1))
            best = max(best, 0.78 + 0.18 * ratio)
        elif len(f_tok) >= 3 and q_tok.startswith(f_tok):
            best = max(best, 0.72)
        elif len(q_tok) >= 4 and q_tok in f_tok:
            best = max(best, 0.55)
    return best


def query_relevance_score(
    query: str,
    artist: str,
    title: str,
    *,
    genre: str = "",
    tags: list[str] | tuple[str, ...] = (),
) -> tuple[float, bool]:
    """Score how well ``(artist, title)`` answers ``query``.

    Returns ``(score, matched_title_or_artist)``.
    ``matched_title_or_artist`` is ``True`` when at least one query token (or
    phrase) matches the track's title or artist name — allowing the caller to
    demote or filter out tracks returned only because a description/tag/channel
    mentioned the query while neither title nor artist matched.
    """
    q_clean = " ".join((query or "").split())
    q_toks = search_tokens(q_clean)
    if not q_toks:
        return 0.0, False

    core_title_raw = _FEAT.sub("", _BRACKETS.sub(" ", title or "")).strip() or (title or "")
    title_toks = search_tokens(title or "")
    core_title_toks = search_tokens(core_title_raw) or title_toks
    artist_toks = search_tokens(artist or "")
    combined_toks = artist_toks + title_toks

    q_phrase = " ".join(q_toks)
    title_phrase = " ".join(core_title_toks)
    full_title_phrase = " ".join(title_toks)
    artist_phrase = " ".join(artist_toks)
    artist_title_phrase = f"{artist_phrase} {title_phrase}".strip()
    title_artist_phrase = f"{title_phrase} {artist_phrase}".strip()

    score = 0.0

    # 1. Exact & phrase matches on title / artist
    if q_phrase and (q_phrase == artist_title_phrase or q_phrase == title_artist_phrase):
        score += 130.0
    elif q_phrase and q_phrase == title_phrase:
        score += 110.0
    elif q_phrase and q_phrase == full_title_phrase:
        score += 102.0
    elif q_phrase and q_phrase == artist_phrase:
        score += 96.0
    else:
        if q_phrase and title_phrase.startswith(q_phrase):
            score += 78.0
        elif q_phrase and len(q_phrase) >= 3 and q_phrase in full_title_phrase:
            score += 58.0
        if q_phrase and artist_phrase.startswith(q_phrase):
            score += 68.0
        elif q_phrase and len(q_phrase) >= 3 and q_phrase in artist_phrase:
            score += 50.0

    # 2. Per-token coverage across title and artist
    title_hits = [_token_match_strength(qt, title_toks) for qt in q_toks]
    artist_hits = [_token_match_strength(qt, artist_toks) for qt in q_toks]
    best_hits = [max(th, ah) for th, ah in zip(title_hits, artist_hits)]

    matched_count = sum(1 for h in best_hits if h >= 0.55)
    coverage = sum(best_hits) / len(q_toks)
    title_coverage = sum(title_hits) / len(q_toks)
    artist_coverage = sum(artist_hits) / len(q_toks)

    score += coverage * 55.0
    score += title_coverage * 18.0
    score += artist_coverage * 14.0

    if matched_count == len(q_toks):
        score += 28.0
        # Multi-word query spanning both artist and title (e.g. "Rayhon Sevgi" or "Sherali Karvon")
        if len(q_toks) >= 2 and max(title_hits) >= 0.75 and max(artist_hits) >= 0.75:
            score += 26.0
            # Exact coverage of all core title words ("Karvon" over "Karvon ko'rdim")
            q_tok_set = set(q_toks)
            if core_title_toks and all(t in q_tok_set for t in core_title_toks):
                score += 18.0
            elif core_title_toks:
                unmatched_title_words = sum(1 for t in core_title_toks if t not in q_tok_set)
                score -= min(10.0, unmatched_title_words * 3.5)

    matched_primary_fields = matched_count > 0 or score >= 45.0

    # 3. Secondary metadata (genre / tags) — tiny tie-break only, never overrides title/artist
    if genre or tags:
        meta_toks = search_tokens(f"{genre} {' '.join(tags[:8])}")
        if meta_toks:
            meta_cov = sum(_token_match_strength(qt, meta_toks) for qt in q_toks) / len(q_toks)
            score += meta_cov * 6.0

    # 4. Slight preference for clean studio titles over noisy re-uploads when query didn't ask for them
    q_tok_set = set(q_toks)
    extra_noise = sum(1 for tok in title_toks if tok in _NOISE_WORDS and tok not in q_tok_set)
    if extra_noise:
        score -= min(6.0, extra_noise * 2.0)
    if "unknown" in artist_toks and "unknown" not in q_tok_set:
        score -= 8.0

    return max(0.0, score), matched_primary_fields


def rank_tracks_for_query(query: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rank tracks by query relevance first, with primary-source preference on equal relevance.

    When a query has real title/artist matches (>= 3 literal characters in query)
    and at least 5 tracks actually match the title or artist, completely unrelated
    tracks (where neither title nor artist matched at all) are filtered out so
    irrelevant noise never crowds out real songs. Smaller result sets keep all rows
    with non-matching items pushed strictly to the bottom.
    """
    if len(items) <= 1:
        return list(items)
    q_toks = search_tokens(query)
    if not q_toks:
        return list(items)

    scored: list[tuple[int, int, int, float, int, dict[str, Any]]] = []
    for idx, track in enumerate(items):
        artist_name = str((track.get("artist") or {}).get("username") or "")
        title = str(track.get("title") or "")
        genre = str(track.get("genre") or "")
        tags = track.get("tags") or ()
        rel, matched = query_relevance_score(
            query,
            artist_name,
            title,
            genre=genre,
            tags=tags if isinstance(tags, (list, tuple)) else (),
        )
        # Bucket relevance in 4-point bands so tracks with equal textual match
        # (e.g. two songs by the queried artist) keep primary-source tracks first
        # (instant direct MP3 playback, no HLS transcode wait).
        rel_band = int(round(rel / 4.0))
        track_id = str(track.get("id") or "")
        is_prim = 1 if (track_id.startswith("p") and len(track_id) == 17) else 0
        plays = int(track.get("playback_count") or 0)
        likes = int(track.get("likes_count") or 0)
        pop = min(8.0, math.log1p(plays) * 0.45 + math.log1p(likes) * 0.65)
        scored.append((1 if matched else 0, rel_band, is_prim, pop, -idx, track))

    # Filter complete non-matches when there is a solid group of real matches (>= 5)
    # so large upstream scrapes don't bury relevant songs under 20 unrelated tracks.
    q_letters = sum(len(t) for t in q_toks)
    direct_matches = [entry for entry in scored if entry[0] == 1]
    if q_letters >= 3 and len(direct_matches) >= 5:
        pool = direct_matches
    else:
        pool = scored

    pool.sort(key=lambda item: (item[0], item[1], item[2], round(item[3], 2), item[4]), reverse=True)
    return [item[5] for item in pool]


def rank_artists_for_query(query: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(items) <= 1:
        return list(items)
    scored: list[tuple[float, bool, float, int, dict[str, Any]]] = []
    for idx, artist in enumerate(items):
        name = str(artist.get("username") or "")
        permalink = str(artist.get("permalink") or "")
        rel, matched = query_relevance_score(query, name, permalink)
        followers = int(artist.get("followers_count") or 0)
        tracks = int(artist.get("track_count") or 0)
        pop = min(10.0, math.log1p(followers) * 0.6 + math.log1p(tracks) * 0.5 + (2.0 if artist.get("verified") else 0.0))
        scored.append((rel, matched, pop, -idx, artist))

    q_letters = sum(len(t) for t in search_tokens(query))
    direct = [e for e in scored if e[1]]
    pool = direct if (q_letters >= 3 and len(direct) >= 2) else scored
    pool.sort(key=lambda item: (round(item[0], 2), item[1], round(item[2], 2), item[3]), reverse=True)
    return [item[4] for item in pool]


def rank_playlists_for_query(query: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(items) <= 1:
        return list(items)
    scored: list[tuple[float, bool, float, int, dict[str, Any]]] = []
    for idx, pl in enumerate(items):
        curator = str((pl.get("artist") or {}).get("username") or "")
        title = str(pl.get("title") or "")
        rel, matched = query_relevance_score(query, curator, title, genre=str(pl.get("genre") or ""))
        likes = int(pl.get("likes_count") or 0)
        count = int(pl.get("track_count") or 0)
        pop = min(8.0, math.log1p(likes) * 0.6 + math.log1p(count) * 0.4)
        scored.append((rel, matched, pop, -idx, pl))
    scored.sort(key=lambda item: (round(item[0], 2), item[1], round(item[2], 2), item[3]), reverse=True)
    return [item[4] for item in scored]
