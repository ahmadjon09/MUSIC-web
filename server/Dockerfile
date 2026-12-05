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
# the runtime matches what CI installs (requirements.txt on Python 3.13).

FROM python:3.13-slim-bookworm AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=7860 \
    AUDIO_CACHE_DIR=/tmp/auralis-audio

# ffmpeg: remux of the resolved stream into seekable mp3 (see docs/DECISIONS.md).
# cloudflared: optional Zero-Worker outbound tunnel so https://base.vebox.uz routes
# both API calls and /api/v1/stream/* audio streams through Cloudflare DNS Proxy.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
    && ARCH="$(dpkg --print-architecture)" \
    && case "$ARCH" in amd64) CF_BIN="cloudflared-linux-amd64" ;; arm64) CF_BIN="cloudflared-linux-arm64" ;; *) CF_BIN="" ;; esac \
    && if [ -n "$CF_BIN" ]; then curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/${CF_BIN}" -o /usr/local/bin/cloudflared && chmod 0755 /usr/local/bin/cloudflared; fi \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first: this layer is cached across code-only rebuilds.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Non-root: the Space only needs to write its audio cache, the extractor's state and
# the database. /data is where Hugging Face persistent storage (or a local volume,
# `docker run -v auralis-data:/data`) is mounted; the app picks it up on its own.
# Without a mount the database lives in the container and resets on restart.
RUN useradd --create-home --uid 1000 auralis \
    && mkdir -p "$AUDIO_CACHE_DIR" /home/auralis/.cache /data \
    && chown -R auralis:auralis /app "$AUDIO_CACHE_DIR" /home/auralis /data

USER auralis
ENV HOME=/home/auralis

EXPOSE 7860

# The healthcheck is the API's own cheap endpoint: no extractor, no upstream call.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/v1/healthz" || exit 1

# One process. The Space's free CPU tier is a single shared core; a second worker
# would only contend with ffmpeg for it.
CMD ["python", "main.py"]
