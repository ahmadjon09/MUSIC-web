"""The Gradio home page: a single, quiet "In deployment" status sheet.

No controls, no inputs, no Gradio chrome. It polls ``/api/v1/healthz`` so the dot
tells the truth rather than pretending.
"""

from __future__ import annotations

import gradio as gr

STATUS_HTML = """
<div class="auralis-status">
  <style>
    .auralis-status{--bg:#12110f;--s1:#191815;--s2:#211f1b;--line:rgba(255,244,224,.075);
      --text:#f5f0e6;--dim:#b9b2a3;--dimmer:#8a8375;--accent:#e8a33d;--ok:#5fa97e;--warn:#d9a13b;--bad:#e0574b;
      position:fixed;inset:0;background:var(--bg);color:var(--text);
      font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
      display:grid;place-items:center;padding:24px;overflow:auto;z-index:9999}
    .auralis-status *{box-sizing:border-box}
    .sheet{width:100%;max-width:620px;background:var(--s1);border:1px solid var(--line);
      border-radius:16px;padding:44px 44px 36px;position:relative}
    .sheet::before{content:"";position:absolute;inset:0 auto auto 0;width:100%;height:2px;
      background:linear-gradient(90deg,var(--accent),transparent 65%);border-radius:16px 16px 0 0;opacity:.85}
    .brand{display:flex;align-items:center;gap:12px;margin-bottom:34px}
    .mark{width:34px;height:34px;border-radius:10px;background:var(--accent);
      display:grid;place-items:center;flex:none}
    .mark svg{display:block}
    .wordmark{font-size:17px;font-weight:600;letter-spacing:-.01em}
    .wordmark span{color:var(--dimmer);font-weight:400;margin-left:8px;font-size:13px;letter-spacing:.04em;text-transform:uppercase}
    h1{font-size:clamp(30px,5.2vw,44px);line-height:1.03;letter-spacing:-.028em;margin:0 0 14px;font-weight:600}
    .lede{color:var(--dim);font-size:16px;line-height:1.6;margin:0 0 32px;max-width:46ch}
    .statusline{display:flex;align-items:center;gap:10px;padding:14px 16px;background:var(--s2);
      border:1px solid var(--line);border-radius:12px;margin-bottom:26px}
    .dot{width:9px;height:9px;border-radius:50%;background:var(--dimmer);flex:none;
      box-shadow:0 0 0 0 rgba(95,169,126,.5)}
    .dot.ok{background:var(--ok);animation:pulse 2.6s ease-out infinite}
    .dot.warn{background:var(--warn)}
    .dot.bad{background:var(--bad)}
    @keyframes pulse{0%{box-shadow:0 0 0 0 rgba(95,169,126,.45)}70%{box-shadow:0 0 0 9px rgba(95,169,126,0)}100%{box-shadow:0 0 0 0 rgba(95,169,126,0)}}
    .statusline strong{font-size:14px;font-weight:600}
    .statusline .sub{color:var(--dimmer);font-size:13px;margin-left:auto;font-variant-numeric:tabular-nums}
    .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;background:var(--line);
      border:1px solid var(--line);border-radius:12px;overflow:hidden}
    .cell{background:var(--s1);padding:14px 16px}
    .cell dt{color:var(--dimmer);font-size:11px;letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px}
    .cell dd{margin:0;font-size:15px;font-variant-numeric:tabular-nums;letter-spacing:-.01em;
      font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
    .foot{margin-top:28px;padding-top:20px;border-top:1px solid var(--line);color:var(--dimmer);
      font-size:12.5px;line-height:1.65;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
    .foot a{color:var(--dim);text-decoration:none;border-bottom:1px solid rgba(185,178,163,.3)}
    .foot a:hover{color:var(--accent);border-color:var(--accent)}
    @media (max-width:520px){.sheet{padding:30px 22px 26px;border-radius:14px}.grid{grid-template-columns:1fr}}
    @media (prefers-reduced-motion:reduce){.dot.ok{animation:none}}
  </style>
  <div class="sheet" role="main">
    <div class="brand">
      <div class="mark" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1A1408" stroke-width="2.4"
             stroke-linecap="round"><path d="M4 14v-4M8.5 17V7M13 20V4M17.5 16V8M22 13v-2"/></svg>
      </div>
      <div class="wordmark">Auralis<span>API</span></div>
    </div>
    <h1>In deployment</h1>
    <p class="lede">The streaming and search API is online. The web client is served separately —
      this Space is the engine, not the shop window.</p>
    <div class="statusline">
      <span class="dot" id="auralis-dot" aria-hidden="true"></span>
      <strong id="auralis-state">Checking status…</strong>
      <span class="sub" id="auralis-latency"></span>
    </div>
    <dl class="grid">
      <div class="cell"><dt>Version</dt><dd id="auralis-version">—</dd></div>
      <div class="cell"><dt>yt-dlp</dt><dd id="auralis-ytdlp">—</dd></div>
      <div class="cell"><dt>Uptime</dt><dd id="auralis-uptime">—</dd></div>
      <div class="cell"><dt>Tracks cached</dt><dd id="auralis-cached">—</dd></div>
    </dl>
    <div class="foot">
      <span>Streams are transient and never stored. Audio belongs to its creators on SoundCloud.</span>
      <span>Health: <a href="/api/v1/healthz">/api/v1/healthz</a></span>
    </div>
  </div>
  <script>
    (function () {
      var base = (window.location.origin || '').split('#')[0];
      function text(id, value) { var el = document.getElementById(id); if (el) el.textContent = value; }
      function fmtUptime(seconds) {
        seconds = Math.max(0, Math.floor(seconds));
        var h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
        if (h > 0) return h + 'h ' + m + 'm';
        if (m > 0) return m + 'm ' + (seconds % 60) + 's';
        return seconds + 's';
      }
      function poll() {
        var started = performance.now();
        fetch('/api/v1/healthz', { cache: 'no-store' })
          .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function (data) {
            var dot = document.getElementById('auralis-dot');
            dot.className = 'dot ' + (data.status === 'ok' ? 'ok' : 'warn');
            text('auralis-state', data.status === 'ok' ? 'All systems operational' : 'Degraded — serving with reduced capacity');
            text('auralis-latency', Math.round(performance.now() - started) + ' ms');
            text('auralis-version', data.version);
            text('auralis-ytdlp', data.ytdlp_version);
            text('auralis-uptime', fmtUptime(data.uptime_seconds));
            text('auralis-cached', (data.audio_cache && data.audio_cache.tracks_cached) || 0);
          })
          .catch(function () {
            document.getElementById('auralis-dot').className = 'dot bad';
            text('auralis-state', 'API unreachable');
            text('auralis-latency', '');
          });
      }
      poll();
      setInterval(poll, 15000);
    })();
  </script>
</div>
"""


STATUS_JS = """
() => {
  const base = window.location.origin;
  const text = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
  const fmtUptime = (seconds) => {
    seconds = Math.max(0, Math.floor(seconds));
    const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
    if (h > 0) return h + "h " + m + "m";
    if (m > 0) return m + "m " + (seconds % 60) + "s";
    return seconds + "s";
  };
  const poll = () => {
    const started = performance.now();
    fetch(base + "/api/v1/healthz", { cache: "no-store" })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((data) => {
        const dot = document.getElementById("auralis-dot");
        if (dot) dot.className = "dot " + (data.status === "ok" ? "ok" : "warn");
        text("auralis-state", data.status === "ok"
          ? "All systems operational"
          : "Degraded — serving with reduced capacity");
        text("auralis-latency", Math.round(performance.now() - started) + " ms");
        text("auralis-version", data.version);
        text("auralis-ytdlp", data.ytdlp_version);
        text("auralis-uptime", fmtUptime(data.uptime_seconds));
        text("auralis-cached", String((data.audio_cache && data.audio_cache.tracks_cached) || 0));
      })
      .catch(() => {
        const dot = document.getElementById("auralis-dot");
        if (dot) dot.className = "dot bad";
        text("auralis-state", "API unreachable");
        text("auralis-latency", "");
      });
  };
  poll();
  setInterval(poll, 15000);
}
"""

STATUS_CSS = """
.gradio-container{padding:0!important;max-width:100%!important;background:#12110f!important}
footer{display:none!important}
.auralis-status{position:fixed!important;inset:0}
"""


def build_status_page() -> tuple[gr.Blocks, str, str]:
    """Return (blocks, css, js) — Gradio 6 takes theme/css/js at mount time."""
    with gr.Blocks(title="Auralis API", analytics_enabled=False) as demo:
        gr.HTML(STATUS_HTML, container=False, show_label=False, js_on_load=STATUS_JS)
    return demo, STATUS_CSS, ""
