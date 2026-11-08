/**
 * Mic recognition.
 *
 * Records ~6 s of audio in the browser, sends it to the API (Shazam), and shows
 * the matched track with a straight-to-play button. The subtle parts:
 *
 *  - `getUserMedia` must be called from a user gesture and needs a secure
 *    context; both failure modes get an explanation, not a console error.
 *  - The recorder is stopped on unmount and the stream's tracks are stopped too,
 *    or the browser keeps the mic indicator lit.
 *  - While recording, a live level meter gives feedback that something is
 *    actually being captured.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { usePlayer } from '../stores/player';
import { Icon } from './Icon';
import type { RecognitionResponse } from '../lib/types';

type Stage = 'idle' | 'requesting' | 'recording' | 'uploading' | 'done' | 'error';

const RECORD_MS = 6000;

export default function RecognitionUI() {
  const [stage, setStage] = useState<Stage>('idle');
  const [result, setResult] = useState<RecognitionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const cleanup = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
    recorderRef.current = null;
    setLevel(0);
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }, []);

  const start = async () => {
    setError(null);
    setResult(null);

    if (!window.isSecureContext) {
      setError('The microphone needs a secure context. Open the site over https (or on localhost).');
      setStage('error');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser does not expose microphone access.');
      setStage('error');
      return;
    }

    setStage('requesting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const name = (err as DOMException)?.name;
      setError(
        name === 'NotAllowedError'
          ? 'Microphone access was blocked. Allow it in the address bar, then try again.'
          : name === 'NotFoundError'
            ? 'No microphone was found on this device.'
            : 'The microphone could not be started.',
      );
      setStage('error');
      return;
    }

    streamRef.current = stream;

    // Level meter: an analyser on the same stream, purely for feedback.
    try {
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const value of data) peak = Math.max(peak, Math.abs(value - 128) / 128);
        setLevel(peak);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      /* the meter is optional; recording still works without it */
    }

    const chunks: Blob[] = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    recorderRef.current = recorder;

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };

    recorder.onstop = async () => {
      cleanup();
      setStage('uploading');
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      try {
        const response = await api.recognize(blob);
        setResult(response);
        setStage('done');
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Recognition failed. Try again in a moment.');
        setStage('error');
      }
    };

    recorder.start();
    setStage('recording');
    setElapsed(0);
    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      const seconds = (Date.now() - startedAt) / 1000;
      setElapsed(seconds);
      if (seconds * 1000 >= RECORD_MS) stopRecording();
    }, 100);
  };

  const playMatch = () => {
    const track = result?.soundcloud_matches?.[0];
    if (!track) return;
    usePlayer.getState().playTrack(track, { label: 'Recognised track', href: '/recognize' });
  };

  const busy = stage === 'requesting' || stage === 'recording' || stage === 'uploading';
  const match = result?.soundcloud_matches?.[0] ?? null;

  return (
    <div>
      <div className="rounded-[16px] border border-line bg-surface-1 p-5 sm:p-7">
        <div className="flex flex-wrap items-center gap-6">
          <button
            type="button"
            onClick={busy ? stopRecording : start}
            disabled={stage === 'uploading'}
            aria-live="polite"
            className={`relative grid h-[92px] w-[92px] shrink-0 place-items-center rounded-full transition ${
              stage === 'recording'
                ? 'bg-accent text-[var(--color-accent-ink)]'
                : 'bg-surface-3 text-ink-0 hover:bg-surface-4'
            } disabled:opacity-60`}
          >
            {stage === 'recording' && (
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-full border-2 border-accent"
                style={{ transform: `scale(${1 + level * 0.35})`, opacity: 0.35 + level * 0.4, transition: 'transform 80ms linear' }}
              />
            )}
            <Icon
              name={stage === 'recording' ? 'close' : stage === 'uploading' ? 'spinner' : 'mic'}
              size={30}
            />
          </button>

          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-medium" aria-live="polite">
              {stage === 'idle' && 'Press to identify what is playing'}
              {stage === 'requesting' && 'Waiting for microphone permission…'}
              {stage === 'recording' && `Listening… ${Math.max(0, RECORD_MS / 1000 - elapsed).toFixed(1)}s`}
              {stage === 'uploading' && 'Matching the fingerprint…'}
              {stage === 'done' && (result?.matched ? 'Found it' : 'No match')}
              {stage === 'error' && 'Could not identify'}
            </p>
            <p className="mt-1 max-w-[58ch] text-[12.5px] leading-relaxed text-ink-2">
              {stage === 'idle' && 'Hold your phone near the speaker. Six seconds of audio is enough; nothing is stored after the match.'}
              {stage === 'recording' && 'Keep it close to the source. Background talking makes this much harder.'}
              {stage === 'uploading' && 'Sending the sample to the recognition service. This takes a second or two.'}
              {stage === 'done' && !result?.matched && 'The sample did not match anything in Shazam’s catalogue. Try again somewhere quieter.'}
              {stage === 'error' && error}
              {(stage === 'idle' || stage === 'recording') && 'Audio goes to the recognition service and is discarded — it is never written to disk here.'}
            </p>

            {stage === 'recording' && (
              <div className="mt-3 h-1 w-full max-w-[280px] overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-100"
                  style={{ width: `${Math.min(100, level * 140)}%` }}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {stage === 'done' && match && (
        <div className="mt-5 rounded-[16px] border border-line bg-surface-1 p-4">
          <p className="mb-3 text-[11px] uppercase tracking-[0.14em] text-ink-2">Matched on Auralis</p>
          <div className="flex flex-wrap items-center gap-4">
            <img
              src={match.artwork.medium || match.artwork.large || '/default-artwork.svg'}
              alt={`${match.title} cover artwork`}
              width="96"
              height="96"
              className="h-24 w-24 rounded-[10px] object-cover"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/default-artwork.svg';
              }}
            />
            <div className="min-w-0 flex-1">
              <a href={`/track/${match.id}`} className="block truncate text-[16px] font-semibold hover:text-accent">
                {match.title}
              </a>
              <p className="truncate text-[13px] text-ink-1">{match.artist.username}</p>
              {result?.elapsed_ms ? (
                <p className="mt-1 text-[11.5px] text-ink-2 nums">Matched in {result.elapsed_ms} ms</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={playMatch}
              className="inline-flex h-10 items-center gap-2 rounded-full bg-accent px-4 text-[13px] font-semibold text-[var(--color-accent-ink)] transition hover:brightness-105"
            >
              <Icon name="play" size={14} /> Play
            </button>
          </div>
        </div>
      )}

      {stage === 'done' && result && !match && result.result && (
        <div className="mt-5 rounded-[16px] border border-line bg-surface-1 p-4">
          <p className="mb-2 text-[11px] uppercase tracking-[0.14em] text-ink-2">Identified — not in the catalogue</p>
          <div className="flex flex-wrap items-center gap-4">
            {result.result.cover_url ? (
              <img src={result.result.cover_url} alt="" width="80" height="80" className="h-20 w-20 rounded-[10px] object-cover" />
            ) : null}
            <div className="min-w-0">
              <p className="truncate text-[15px] font-semibold">{result.result.title}</p>
              <p className="truncate text-[13px] text-ink-1">{result.result.artist}</p>
            </div>
            {result.result.shazam_url && (
              <a
                href={result.result.shazam_url}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto inline-flex items-center gap-1.5 text-[12.5px] text-accent hover:underline"
              >
                Open on Shazam <Icon name="external" size={12} />
              </a>
            )}
          </div>
          <p className="mt-3 text-[12px] text-ink-2">
            SoundCloud search did not find a streamable copy of this recording. Try searching for it by name.
          </p>
        </div>
      )}

      {stage === 'error' && !error?.includes('secure') && (
        <button
          type="button"
          onClick={start}
          className="mt-4 rounded-full border border-line px-4 py-2 text-[13px] text-ink-1 transition hover:border-line-strong hover:text-ink-0"
        >
          Try again
        </button>
      )}
    </div>
  );
}
