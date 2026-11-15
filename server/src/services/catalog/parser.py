"""Turn a listing page into track rows, and keep doing so when the page changes.

One page shape has been observed: each track is a block carrying its direct audio
address in a ``data-mp3`` attribute, with the artist and title as links inside it,
a ``dur`` span, and internal links to the song and artist pages. That is strategy
one, and it is the only one that yields clean titles.

Sites redesign. So the parser degrades instead of failing:

1. **structured**: the observed layout (class names, link shapes).
2. **attributes**: any element whose attribute value names an ``.mp3`` file
   (``data-url``, ``href``, ``<source src>`` ...), with the nearest container's
   text as the label.
3. **raw**: every ``.mp3`` address in the markup, labelled from the file name.

A result from strategy two or three sets ``drifted``, which the caller counts and
logs so a layout change is noticed even though users keep getting results.

Everything is tolerant of the artefacts seen in real pages: markdown-wrapped
attribute values (``[url](url)``), HTML entities, and percent-escapes that were
truncated mid-sequence.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import unquote, urljoin, urlsplit

from selectolax.lexbor import LexborHTMLParser, LexborNode

from .text import clean, norm_key

_URL_START = re.compile(r"https?://", re.IGNORECASE)
_MARKDOWN_LINK = re.compile(r"\[[^\]]*\]\((?P<url>.+)\)\s*$", re.DOTALL)
_STRAY_EQUALS = re.compile(r"%=([0-9A-Fa-f]{2})")
_UI_LABELS = re.compile(
    r"(?:\s+(?:play|pause|download|listen|mp3|скачать|слушать|скачать mp3|download mp3))+\s*$", re.IGNORECASE
)
_MP3_IN_TEXT = re.compile(r"https?://[^\s\"'<>\\]+?\.mp3(?:\?[^\s\"'<>\\]*)?", re.IGNORECASE)
_DURATION = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{2})")
_BAD_PERCENT = re.compile(r"%(?![0-9A-Fa-f]{2})")
_DASH_SPLIT = re.compile(r"\s+[-–—]\s+")

_CONTAINER_TAGS = {"li", "tr", "article", "div", "p", "section"}
_ATTRIBUTE_NAMES = ("data-mp3", "data-url", "data-src", "data-file", "data-audio", "data-stream", "data-track", "href", "src")


@dataclass(frozen=True, slots=True)
class Row:
    key: str  # stable identity: the song page path, else a text key
    title: str
    artist: str
    mp3_url: str
    duration_s: int = 0
    page_path: str | None = None  # internal song page
    artist_path: str | None = None  # internal artist page
    image_url: str | None = None


@dataclass(slots=True)
class Listing:
    rows: list[Row]
    strategy: str  # structured | attributes | raw | none
    drifted: bool
    challenge: bool = False


# --------------------------------------------------------------------------- #
# small extractors
# --------------------------------------------------------------------------- #
def extract_url(value: str | None) -> str | None:
    """The address inside an attribute value, tolerating markdown wrappers.

    ``[url](url)`` is unwrapped to its target. Parentheses are legal inside the
    address (file names like ``Song_(tag).mp3`` are common), so the address is cut
    by structure, never by stopping at ``)``.
    """
    if not value:
        return None
    text = value.strip()
    wrapped = _MARKDOWN_LINK.match(text)
    if wrapped:
        text = wrapped.group("url").strip()
    text = text.strip("<>\"' \t\r\n")
    start = _URL_START.search(text)
    if start is None:
        return None
    url = text[start.start():].split()[0].rstrip(".,;:")
    return url if urlsplit(url).netloc else None


def extract_listing_url(value: str | None, origin: str) -> str | None:
    """Resolve relative media attributes against the source, in addition to absolute URLs."""
    absolute = extract_url(value)
    if absolute:
        return absolute
    if not value or not origin:
        return None
    value = value.strip().strip("<>\"' \t\r\n")
    if not value or value.startswith(("#", "?")) or re.match(r"^[a-z][a-z0-9+.-]*:", value, re.I):
        return None
    resolved = urljoin(origin + "/", value)
    return resolved if urlsplit(resolved).scheme in ("http", "https") and urlsplit(resolved).netloc else None


def normalize_path(href: str | None, origin: str = "") -> str | None:
    """An internal path, or ``None`` for anything that leaves the site."""
    if not href:
        return None
    value = href.strip()
    if value.lower().startswith(("http://", "https://")):
        parts = urlsplit(value)
        if origin and f"{parts.scheme}://{parts.netloc}" != origin:
            return None
        value = parts.path + (f"?{parts.query}" if parts.query else "")
    if not value.startswith("/") or value.startswith("//"):
        return None
    # "%D0%=BD" is a damaged "%D0%BD": drop the stray "=", then escape any
    # remaining bare "%" so the path is at least a valid request target.
    value = _STRAY_EQUALS.sub(r"%\1", value)
    return _BAD_PERCENT.sub("%25", value)


def parse_duration(text: str | None) -> int:
    if not text:
        return 0
    match = _DURATION.search(text)
    if not match:
        return 0
    hours, minutes, seconds = match.groups()
    return int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds)


def split_filename(url: str) -> tuple[str, str]:
    """``Artist - Title_(site.net).mp3`` -> (artist, title)."""
    name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
    name = re.sub(r"\.mp3$", "", name, flags=re.IGNORECASE).replace("_", " ")
    return split_label(clean(name))


def split_label(label: str) -> tuple[str, str]:
    parts = _DASH_SPLIT.split(label, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return clean(parts[0]), clean(parts[1])
    return "", clean(label)


def _text(node: LexborNode | None) -> str:
    return clean(node.text(separator=" ")) if node is not None else ""


def _first(node: LexborNode, *selectors: str) -> LexborNode | None:
    for selector in selectors:
        found = node.css_first(selector)
        if found is not None:
            return found
    return None


def looks_like_challenge(html: str) -> bool:
    from .fetcher import looks_like_challenge as _impl

    return _impl(html)


# --------------------------------------------------------------------------- #
# strategies
# --------------------------------------------------------------------------- #
def _row_key(page_path: str | None, artist: str, title: str, mp3_url: str) -> str:
    if page_path:
        return page_path
    if artist or title:
        return "n:" + norm_key(artist, title)
    return "u:" + urlsplit(mp3_url).path


def _structured(tree: LexborHTMLParser, origin: str) -> tuple[list[Row], int]:
    """The observed layout. Returns the rows and how many lacked structure."""
    rows: list[Row] = []
    weak = 0
    for node in tree.css("[data-mp3]"):
        mp3 = extract_listing_url(node.attributes.get("data-mp3"), origin)
        if not mp3:
            continue
        artist_node = _first(node, ".track__artist", 'a[href*="/artist/"]')
        title_node = _first(node, ".track__title", 'a.link[href*="/song/"]')
        artist = _text(artist_node)
        title = _text(title_node)
        if not (artist and title):
            container = _first(node, ".track__name", ".title")
            guessed_artist, guessed_title = split_label(_text(container)) if container else ("", "")
            artist = artist or guessed_artist
            title = title or guessed_title
        if not (artist and title):
            weak += 1
            file_artist, file_title = split_filename(mp3)
            artist = artist or file_artist
            title = title or file_title
        if not title:
            continue

        page_path = None
        for anchor in node.css('a[href*="/song/"]'):
            page_path = normalize_path(anchor.attributes.get("href"), origin)
            if page_path:
                break
        artist_path = normalize_path(artist_node.attributes.get("href"), origin) if artist_node else None
        if artist_path and "/artist/" not in artist_path:
            artist_path = None
        image = None
        img = node.css_first("img")
        if img is not None:
            image = extract_listing_url(img.attributes.get("data-src") or img.attributes.get("src"), origin)
        duration = parse_duration(_text(_first(node, ".dur", ".duration", "[class*='dur']")))
        rows.append(
            Row(
                key=_row_key(page_path, artist, title, mp3),
                title=title, artist=artist, mp3_url=mp3, duration_s=duration,
                page_path=page_path, artist_path=artist_path, image_url=image,
            )
        )
    return rows, weak


def _container_text(node: LexborNode) -> str:
    """Text of the nearest row-like ancestor, without the control's own label."""
    own = _text(node)
    current: LexborNode | None = node
    for _ in range(4):
        if current is None:
            break
        if current.tag in _CONTAINER_TAGS:
            text = _text(current)
            if own and text.endswith(own) and text != own:
                text = text[: -len(own)].strip()
            elif own and text.startswith(own) and text != own:
                text = text[len(own):].strip()
            text = _UI_LABELS.sub("", text).strip()
            if len(text) >= 5:
                return text
        current = current.parent
    return ""


def _attributes(tree: LexborHTMLParser, origin: str) -> list[Row]:
    rows: list[Row] = []
    seen: set[str] = set()
    for node in tree.css("*"):
        attrs = node.attributes
        for name in _ATTRIBUTE_NAMES:
            value = attrs.get(name)
            if not value or ".mp3" not in value.lower():
                continue
            url = extract_listing_url(value, origin)
            if not url or url in seen:
                continue
            seen.add(url)
            artist, title = split_label(_container_text(node))
            if not title or len(title) > 160:
                artist, title = split_filename(url)
            if not title:
                continue
            rows.append(Row(key=_row_key(None, artist, title, url), title=title, artist=artist, mp3_url=url))
    return rows


def _raw(html: str) -> list[Row]:
    rows: list[Row] = []
    seen: set[str] = set()
    for match in _MP3_IN_TEXT.finditer(html):
        url = match.group(0).rstrip(".,;:)")
        if url in seen:
            continue
        seen.add(url)
        artist, title = split_filename(url)
        if title:
            rows.append(Row(key=_row_key(None, artist, title, url), title=title, artist=artist, mp3_url=url))
    return rows


def _dedupe(rows: list[Row]) -> list[Row]:
    seen: set[str] = set()
    out: list[Row] = []
    for row in rows:
        identity = row.key if row.key.startswith("/") else f"{norm_key(row.artist, row.title)}|{row.duration_s // 10}"
        if identity in seen:
            continue
        seen.add(identity)
        out.append(row)
    return out


def parse_listing(html: str, origin: str = "") -> Listing:
    """Parse any page that lists tracks (search, artist or song page)."""
    if not html or not html.strip():
        return Listing([], "none", False)
    challenge = looks_like_challenge(html)
    tree = LexborHTMLParser(html)

    rows, weak = _structured(tree, origin)
    if rows:
        return Listing(_dedupe(rows), "structured", drifted=weak * 2 > len(rows), challenge=challenge)
    rows = _attributes(tree, origin)
    if rows:
        return Listing(_dedupe(rows), "attributes", drifted=True, challenge=challenge)
    rows = _raw(html)
    if rows:
        return Listing(_dedupe(rows), "raw", drifted=True, challenge=challenge)
    return Listing([], "none", drifted=False, challenge=challenge)
