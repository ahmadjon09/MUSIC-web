# Auralis API — optional container image for local / self-hosted runs ONLY.
# The Hugging Face Space uses the Gradio SDK (see README.md frontmatter:
# sdk: gradio, app_file: app.py) so it can run on ZeroGPU hardware; the
# Space never reads this Dockerfile.
#
# Why Docker rather than the Gradio SDK: the Space must own its port outright.
# The Gradio SDK relauncher starts the app on a port of its choosing and then
# proxies to it; when the container comes back up on a different port (or a
# previous process is still holding 7860) the browser is handed a port that is
# either dead or belongs to a half-dead process — the "zombie port". Here the
# contract is explicit: this image always binds 7860, and `app_port` in README.md
# says the same number.
#
# ffmpeg and uvloop are the only native dependencies; both are installed here so
# the runtime matches docs/RESEARCH.md exactly.

FROM python:3.13-slim-bookworm AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=7860 \
    AUDIO_CACHE_DIR=/tmp/auralis-audio

# ffmpeg: remux of the resolved stream into seekable mp3 (see docs/DECISIONS.md).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first: this layer is cached across code-only rebuilds.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Non-root: the Space only needs to write its audio cache and yt-dlp's state.
RUN useradd --create-home --uid 1000 auralis \
    && mkdir -p "$AUDIO_CACHE_DIR" /home/auralis/.cache \
    && chown -R auralis:auralis /app "$AUDIO_CACHE_DIR" /home/auralis

USER auralis
ENV HOME=/home/auralis

EXPOSE 7860

# The healthcheck is the API's own cheap endpoint: no yt-dlp, no upstream call.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/v1/healthz" || exit 1

# One process. The Space's free CPU tier is a single shared core; a second worker
# would only contend with ffmpeg for it.
CMD ["python", "main.py"]
