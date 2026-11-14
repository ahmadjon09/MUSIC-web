---
title: Auralis Audio Studio
emoji: 🎧
colorFrom: yellow
colorTo: gray
sdk: gradio
sdk_version: "6.31.0"
python_version: "3.12"
app_file: app.py
startup_duration_timeout: 15m
pinned: false
license: mit
short_description: Audio spectrum analysis and listening service
---

# Auralis Audio Studio

Upload an audio excerpt at `/studio/` to inspect its frequency balance and level. Analysis is limited to the first 30 seconds. On ZeroGPU, the spectral computation runs on an allocated GPU; outside ZeroGPU it runs on CPU. Only upload audio you have permission to use.

The listening API runs as a supervised Node service on public port 7860. Python launches the Gradio analysis service on an internal port. Node handles API requests and audio streaming directly; only `/studio/` is forwarded to Gradio.

Process liveness is available at `/api/v1/healthz`, and measured catalog availability at `/api/v1/status`. A successful process-health response does not prove catalog availability or GPU readiness.

Keep ZeroGPU selected for this Gradio SDK deployment. Configure catalog credentials as Space Secrets. If persistent storage is attached at `/data`, set `DATABASE_PATH=/data/auralis.sqlite` in Space Variables. Otherwise the temporary database is lost when the container is replaced.

The launcher installs locked Node dependencies on first startup and when the lockfile or Node version changes. No model weights are downloaded for spectral analysis. GPU availability and quota can affect analysis without requiring a GPU for normal listening requests.
