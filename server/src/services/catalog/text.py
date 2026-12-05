"""Text helpers shared by the parser and the merge: cleaning, keys, similarity."""

from __future__ import annotations

import re
import unicodedata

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


def clean(text: str | None) -> str:
    """Collapse whitespace, drop invisible characters and site watermarks."""
    if not text:
        return ""
    value = _ZERO_WIDTH.sub("", text)
    value = _WATERMARK.sub("", value)
    return _SPACE.sub(" ", value).strip(" \t\r\n-–—_|")


def fold(text: str) -> str:
    """Lower-case and strip accents; keeps Cyrillic and other scripts intact."""
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def tokens(text: str) -> list[str]:
    return [t for t in _NON_WORD.split(fold(text)) if t]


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


def query_terms(query: str) -> list[str]:
    """The words a search must account for, folded and de-duplicated."""
    seen: list[str] = []
    for token in tokens(query):
        if token not in seen:
            seen.append(token)
    return seen


def relevance(query: str, artist: str, title: str) -> float:
    """How much a track answers ``query``, in [0, 1].

    A search is a list of words and every one of them has to be paid for: a track
    that misses a word scores nothing, however many of the others it carries. That
    is what stops "abba dancing queen" from ranking an unrelated regional song that
    happens to contain "dancing" above the record the listener asked for.

    A word found at the start of the title is worth most, then inside the title,
    then in the artist, then as the start of a longer word ("shohruh" meets
    "Shohruhxon"). Exact runs add a little, so ties keep the source's own order.
    """
    words = query_terms(query)
    if not words:
        return 0.0
    title_tokens = tokens(_BRACKETS.sub(" ", title))
    artist_tokens = tokens(artist)
    title_start = " ".join(title_tokens[: max(1, min(3, len(words)))])
    folded_title = " ".join(title_tokens)
    folded_query = " ".join(words)
    total = 0.0
    for index, word in enumerate(words):
        if word in title_tokens:
            weight = 0.7 if index == 0 or word in title_start.split() else 0.5
        elif word in artist_tokens:
            weight = 0.4
        elif any(token.startswith(word) for token in (*artist_tokens, *title_tokens)):
            # A prefix is how a search box usually meets a longer name ("shohruh").
            weight = 0.2
        else:
            return 0.0
        total += weight
    score = total / len(words)
    folded_all = " ".join([*artist_tokens, *title_tokens])
    if folded_query and folded_query in folded_title:
        score += 0.25
    # "abba - dancing queen": the words answer each other in one run, which is as
    # close to the requested record as a catalogue gets.
    if folded_query and folded_query in folded_all:
        score += 0.15
    return min(1.0, score)


def slugify(text: str, limit: int = 60) -> str:
    value = unicodedata.normalize("NFKD", text.lower())
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    value = re.sub(r"[^a-z0-9]+", "-", value).strip("-")
    return value[:limit]
