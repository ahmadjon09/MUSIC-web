---
title: Auralis API
emoji: 🎧
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
license: mit
short_description: API for the Auralis music player
---

# Auralis API

The API runs as a Node service on port 7860. Process liveness is available at `/api/v1/healthz`, and measured catalog availability at `/api/v1/status`.

Use CPU hardware for this Docker Space. If persistent storage is attached at `/data`, set `DATABASE_PATH=/data/auralis.sqlite` in Space Variables. The default temporary database is lost when the container is replaced.

Configure catalog credentials as Space Secrets. Set `SITE_ORIGIN` to the frontend's public origin if it differs from the image default.
