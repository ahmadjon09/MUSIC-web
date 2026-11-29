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

from .text import clean, norm_key, slugify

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
def extract_url(value: str | None, origin: str = "") -> str | None:
    """The address inside an attribute value, tolerating markdown wrappers.

    ``[url](url)`` is unwrapped to its target. Parentheses are legal inside the
    address (file names like ``Song_(tag).mp3`` are common), so the address is cut
    by structure, never by stopping at ``)``. Protocol-relative (``//host/...``) and
    root-relative (``/...`` when ``origin`` is given) addresses are resolved too.
    """
    if not value:
        return None
    text = value.strip()
    wrapped = _MARKDOWN_LINK.match(text)
    if wrapped:
        text = wrapped.group("url").strip()
    text = text.strip("<>\"' \t\r\n")
    start = _URL_START.search(text)
    if start is not None:
        url = text[start.start():].split()[0].rstrip(".,;:")
        parts = urlsplit(url)
        if parts.scheme in ("http", "https") and parts.netloc and not parts.username and not parts.password:
            return url
        return None
    if text.startswith("//") and len(text) > 3:
        scheme = urlsplit(origin).scheme or "https"
        url = f"{scheme}:{text.split()[0].rstrip('.,;:')}"
        parts = urlsplit(url)
        if parts.netloc and not parts.username and not parts.password:
            return url
        return None
    if origin and text.startswith("/") and not text.startswith("//"):
        base = origin.rstrip("/")
        url = f"{base}{text.split()[0].rstrip('.,;:')}"
        parts = urlsplit(url)
        if parts.scheme in ("http", "https") and parts.netloc:
            return url
    return None


def valid_public_mp3_url(value: str | None, origin: str = "") -> str | None:
    """A playable HTTP(S) MP3 stream URL, or ``None`` for restricted/non-MP3 links."""
    url = extract_url(value, origin)
    if not url:
        return None
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return None
    if parts.username is not None or parts.password is not None:
        return None
    if not parts.path.lower().endswith(".mp3"):
        return None
    return url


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
    hours_raw, minutes_raw, seconds_raw = match.groups()
    minutes = int(minutes_raw)
    seconds = int(seconds_raw)
    if seconds >= 60 or (hours_raw is not None and minutes >= 60):
        return 0
    return int(hours_raw or 0) * 3600 + minutes * 60 + seconds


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


def _image_url(node: LexborNode, origin: str) -> str | None:
    image = node.css_first("img")
    if image is None:
        image = node.css_first("source[srcset]")
    if image is None:
        return None
    attrs = image.attributes
    value = next((attrs.get(name) for name in (
        "data-src", "data-lazy-src", "data-original", "data-image", "data-cover", "src"
    ) if attrs.get(name)), None)
    if not value and attrs.get("srcset"):
        value = attrs["srcset"].split(",", 1)[0].strip().split()[0]
    if not value:
        return None
    return extract_url(urljoin(origin.rstrip("/") + "/", value), origin)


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


def _onesongblock(block: LexborNode, mp3: str, origin: str, canonical_path: str | None) -> Row | None:
    """Parse the hero ``div.onesongblock`` on a single-song page."""
    artist_node = _first(block, ".onesongblock-name-artist", 'a[href*="/artist/"]')
    title_node = _first(block, ".onesongblock-name-title")
    artist = _text(artist_node)
    title = _text(title_node)
    if not (artist and title):
        heading = _first(block, "h3.onesongblock-name", "h1", "h3")
        guessed_artist, guessed_title = split_label(_text(heading)) if heading else ("", "")
        artist = artist or guessed_artist
        title = title or guessed_title
    if not (artist and title):
        file_artist, file_title = split_filename(mp3)
        artist = artist or file_artist
        title = title or file_title
    if not title:
        return None
    duration = parse_duration(_text(_first(block, ".onesongblock-duration", ".dur", ".duration", "[class*='dur']")))
    if duration <= 0:
        return None
    page_path = canonical_path
    if not page_path:
        for anchor in block.css('a[href*="/song/"]'):
            page_path = normalize_path(anchor.attributes.get("href"), origin)
            if page_path:
                break
    artist_path = None
    for anchor in block.css('a[href*="/artist/"]'):
        artist_path = normalize_path(anchor.attributes.get("href"), origin)
        if artist_path and "/artist/" in artist_path:
            break
    image = _image_url(block, origin)
    return Row(
        key=_row_key(page_path, artist, title, mp3),
        title=title,
        artist=artist,
        mp3_url=mp3,
        duration_s=duration,
        page_path=page_path,
        artist_path=artist_path,
        image_url=image,
    )


def _canonical_song_path(tree: LexborHTMLParser, origin: str) -> str | None:
    for selector, attr in (('link[rel="canonical"]', "href"), ('meta[property="og:url"]', "content")):
        node = tree.css_first(selector)
        if node is not None:
            path = normalize_path(node.attributes.get(attr), origin)
            if path and path.startswith("/song/"):
                return path
    return None


def _structured(tree: LexborHTMLParser, origin: str) -> tuple[list[Row], int]:
    """The observed layout: public playable ``div.chkd[data-mp3]`` cards and ``div.onesongblock``.

    Non-public / region-restricted entries in listings omit ``data-mp3`` or omit
    their ``.dur`` duration span; both are skipped so only public playable MP3
    streams enter the catalogue.
    """
    rows: list[Row] = []
    weak = 0
    seen_blocks: set[int] = set()
    canonical_song = _canonical_song_path(tree, origin)

    for block in tree.css("div.onesongblock"):
        play_btn = _first(block, ".onesongblock-play[data-mp3]", "[data-mp3]", 'a[href$=".mp3"]')
        if play_btn is None:
            continue
        raw_mp3 = play_btn.attributes.get("data-mp3") or play_btn.attributes.get("href")
        mp3 = valid_public_mp3_url(raw_mp3, origin)
        if not mp3:
            continue
        hero = _onesongblock(block, mp3, origin, canonical_song)
        if hero is not None:
            rows.append(hero)
            seen_blocks.add(block.mem_id)

    for node in tree.css("[data-mp3]"):
        # Skip controls inside a hero block already parsed above (e.g. a.onesongblock-play).
        parent_hero = node.parent
        in_hero = False
        for _ in range(5):
            if parent_hero is None:
                break
            if parent_hero.mem_id in seen_blocks or "onesongblock" in (parent_hero.attributes.get("class") or "").split():
                in_hero = True
                break
            parent_hero = parent_hero.parent
        if in_hero:
            continue

        mp3 = valid_public_mp3_url(node.attributes.get("data-mp3"), origin)
        if not mp3:
            continue
        duration = parse_duration(_text(_first(node, ".dur", ".duration", "[class*='dur']")))
        if duration <= 0:
            # Restricted / non-public tracks on listing & artist pages carry no playable duration.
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
        image = _image_url(node, origin)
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
            url = valid_public_mp3_url(value, origin)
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
        url = valid_public_mp3_url(match.group(0).rstrip(".,;:)"))
        if not url or url in seen:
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


def parse_music_pages(html: str, origin: str = "") -> Listing:
    """Parse listings whose cards link to a track page rather than an MP3."""
    if not html or not html.strip():
        return Listing([], "none", False)
    tree = LexborHTMLParser(html)
    rows: list[Row] = []
    seen: set[str] = set()

    for anchor in tree.css('a[href*="/music/"]'):
        page_path = normalize_path(anchor.attributes.get("href"), origin)
        if not page_path or page_path.rstrip("/").endswith("/download"):
            continue
        label = _text(anchor)
        if not label or label.lower() in {"download", "listen", "play", "mp3"}:
            continue
        if page_path in seen:
            continue

        # Search cards repeat the title link and the accessible download link.
        # The smallest ancestor that contains the artist, cover and duration is
        # the useful card; falling back to the smallest ancestor with any two.
        current: LexborNode | None = anchor
        card: LexborNode | None = None
        best_score = -1
        for _ in range(7):
            if current is None:
                break
            music_paths = {
                path for link in current.css('a[href*="/music/"]')
                if (path := normalize_path(link.attributes.get("href"), origin))
                and not path.rstrip("/").endswith("/download")
            }
            # Never let a wrapper around neighboring cards donate its image,
            # artist, or duration to this track.
            if len(music_paths) <= 1:
                has_cover = current.css_first("img") is not None
                music_links = [
                    link for link in current.css('a[href*="/music/"]')
                    if normalize_path(link.attributes.get("href"), origin) == page_path
                ]
                has_artist = current.css_first('a[href*="/artist/"]') is not None or len(music_links) > 1
                has_duration = bool(parse_duration(_text(current)))
                score = int(has_cover) + int(has_artist) + int(has_duration)
                if score > best_score:
                    card, best_score = current, score
                if score >= 3:
                    card = current
                    break
            current = current.parent

        artist_anchor = card.css_first('a[href*="/artist/"]') if card is not None else None
        artist = _text(artist_anchor)
        artist_path = normalize_path(artist_anchor.attributes.get("href"), origin) if artist_anchor else None
        duration = parse_duration(_text(card)) if card is not None else 0
        image = _image_url(card, origin) if card is not None else None
        image_node = card.css_first("img") if card is not None else None
        image_title = clean(image_node.attributes.get("alt") or "") if image_node is not None else ""
        labels = []
        if card is not None:
            for link in card.css('a[href*="/music/"]'):
                if normalize_path(link.attributes.get("href"), origin) != page_path:
                    continue
                value = _text(link)
                if value and len(value) <= 120 and not re.search(r"download|yuklab olish|qo['’]?shig['’]?ini", value, re.I):
                    if value not in labels:
                        labels.append(value)
        if not artist and len(labels) > 1:
            # The observed card order is artist first, song title second. Do not
            # infer these roles from string length: short artist names are common.
            artist, title = labels[0], labels[-1]
            if image_title:
                title = image_title
                artist = next((value for value in labels if value != title), artist)
        elif artist:
            title = image_title or label
            if title.casefold() == artist.casefold():
                title = next((value for value in labels if value.casefold() != artist.casefold()), "")
        else:
            artist, title = split_label(label)
            title = image_title or title
        artist = clean(artist)
        title = clean(title)
        if not title or len(title) > 160:
            continue
        if not artist_path and artist and artist != "Unknown artist":
            artist_slug = slugify(re.sub(r"['’ʻʼ`´]", "", artist))
            artist_path = f"/artist/{artist_slug}" if artist_slug else None
        # The public page's download action is the stable resolver; its response
        # may redirect to a short-lived media address.
        download_url = urljoin(origin.rstrip("/") + "/", page_path.lstrip("/").rstrip("/") + "/download")
        rows.append(Row(
            key=page_path,
            title=title,
            artist=artist or "Unknown artist",
            mp3_url=download_url,
            duration_s=duration,
            page_path=page_path,
            artist_path=artist_path,
            image_url=image,
        ))
        seen.add(page_path)

    if rows:
        return Listing(_dedupe(rows), "structured", drifted=False, challenge=looks_like_challenge(html))
    return Listing([], "none", False, challenge=looks_like_challenge(html))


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
