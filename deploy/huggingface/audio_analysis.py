"""Bounded spectral analysis of an uploaded audio excerpt."""

from __future__ import annotations

import numpy as np

MAX_SECONDS = 30
FFT_SIZE = 2048


def prepare_audio(audio):
    if audio is None:
        raise ValueError("Choose an audio file first")
    rate, raw = audio
    if not isinstance(rate, (int, np.integer)) or not 8000 <= rate <= 48000:
        raise ValueError("Unsupported sample rate")
    data = np.asarray(raw)
    if (
        data.ndim not in (1, 2)
        or data.shape[0] == 0
        or (data.ndim == 2 and data.shape[1] > 8)
    ):
        raise ValueError("Unsupported audio")
    data = data[: int(rate) * MAX_SECONDS]
    is_integer = np.issubdtype(data.dtype, np.integer)
    scale = (
        max(abs(np.iinfo(data.dtype).min), np.iinfo(data.dtype).max)
        if is_integer
        else 1
    )
    signal = data.astype(np.float32) / scale
    if signal.ndim == 2:
        signal = signal.mean(axis=1)
    if not np.isfinite(signal).all():
        raise ValueError("Audio contains invalid samples")
    return float(rate), np.ascontiguousarray(signal)


def summarize(rate, signal, power):
    freqs = np.fft.rfftfreq(FFT_SIZE, d=1.0 / rate)
    total = float(power.sum())
    centroid = float(np.dot(power, freqs) / total) if total > 1e-20 else 0.0
    peak = float(freqs[int(power.argmax())]) if total > 1e-20 else 0.0
    rms = float(np.sqrt(np.mean(signal.astype(np.float64) ** 2)))
    return {
        "analyzed_seconds": round(len(signal) / rate, 3),
        "analysis_sample_rate_hz": round(rate, 3),
        "spectral_centroid_hz": round(centroid, 2),
        "peak_frequency_hz": round(peak, 2),
        "rms_dbfs": round(20 * np.log10(max(rms, 1e-12)), 2),
    }


def spectrum(audio, *, use_cuda=False):
    rate, signal = prepare_audio(audio)
    padded = np.pad(signal, (0, max(0, FFT_SIZE - len(signal))))
    if use_cuda:
        # Called only from a spaces.GPU-decorated function after allocation.
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("Audio analysis accelerator is temporarily unavailable")
        with torch.inference_mode():
            samples = torch.from_numpy(padded).to(device="cuda", dtype=torch.float32)
            window = torch.hann_window(FFT_SIZE, periodic=False, device="cuda")
            frames = samples.unfold(0, FFT_SIZE, FFT_SIZE // 2) * window
            power = (
                torch.fft.rfft(frames, dim=1).abs().square().mean(dim=0).cpu().numpy()
            )
    else:
        frames = np.lib.stride_tricks.sliding_window_view(padded, FFT_SIZE)[
            :: FFT_SIZE // 2
        ]
        power = (np.abs(np.fft.rfft(frames * np.hanning(FFT_SIZE), axis=1)) ** 2).mean(
            axis=0
        )
    result = summarize(rate, signal, power)
    result["accelerator"] = "GPU" if use_cuda else "CPU"
    return result
