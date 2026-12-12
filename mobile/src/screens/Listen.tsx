import { useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, View } from 'react-native';
import { AudioLines, Mic, Search, Square } from 'lucide-react-native';
import { getRecordingPermissionsAsync, RecordingPresets, requestRecordingPermissionsAsync, useAudioRecorder } from 'expo-audio';
import { api } from '../core/api';
import { eraseClip, readClip } from '../core/device';
import { uniqueTracks, type RecognitionResponse } from '../core/model';
import { go } from '../core/navigation';
import { pause } from '../core/player';
import { useStore } from '../core/store';
import { Button, Header, T, Tap } from '../ui/controls';
import { s, useUI } from '../ui/theme';
import { TrackRow } from '../ui/Tracks';

export function Listen({ listenAt }: { listenAt?: number }) {
  const { c, t, layout } = useUI();
  const online = useStore(state => state.online);
  const [phase, setPhase] = useState<'idle' | 'asking' | 'recording' | 'matching'>('idle');
  const [result, setResult] = useState<RecognitionResponse>();
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') job.current?.abort();
    });
    return () => { sub.remove(); job.current?.abort(); };
  }, []);

  async function identify() {
    if (job.current) { job.current.abort(); return; }
    const controller = new AbortController();
    const { signal } = controller;
    job.current = controller;
    setPhase('asking');
    setError('');
    setResult(undefined);
    let clip: string | null = null;
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (signal.aborted) return;
      if (!permission.granted) return setError('Microphone access is off. You can still search by name.');
      pause();
      await recorder.prepareToRecordAsync();
      clip = recorder.uri;
      if (signal.aborted) return;
      setPhase('recording');
      const url = await new Promise<string>((resolve, reject) => {
        const finish = (uri?: string | null) => {
          sub.remove();
          signal.removeEventListener('abort', cancel);
          clearTimeout(timeout);
          if (uri) resolve(uri); else reject(new Error('no_clip'));
        };
        const cancel = () => {
          void recorder.stop().catch(() => undefined);
          finish();
        };
        const sub = recorder.addListener('recordingStatusUpdate', status => {
          if (status.isFinished || status.hasError) finish(status.url);
        });
        const timeout = setTimeout(cancel, 12_000);
        signal.addEventListener('abort', cancel);
        recorder.record({ forDuration: 8 });
      });
      setPhase('matching');
      const audio = await readClip(url);
      clip = null;
      if (signal.aborted) return;
      const response = await api.request<RecognitionResponse>('/recognize', { method: 'POST', clip: audio, signal });
      if (!signal.aborted) setResult(response);
    } catch {
      if (!signal.aborted) setError('Try again in a moment.');
    } finally {
      if (clip) eraseClip(clip);
      job.current = null;
      setPhase('idle');
    }
  }

  const tracks = result ? uniqueTracks([...(result.primary ? [result.primary] : []), ...result.matches]) : [];
  // The Quick Settings tile and the launcher shortcut open this screen with a new
  // `listenAt` value. Only start on our own when the microphone was already allowed:
  // a first-time listener should see the explanation before a system prompt.
  useEffect(() => {
    if (!listenAt || job.current) return;
    let cancelled = false;
    void getRecordingPermissionsAsync().then(permission => {
      if (!cancelled && permission.granted) void identify();
    }).catch(() => undefined);
    return () => { cancelled = true; };
    // `identify` closes over the same recorder and refs for the life of the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenAt]);

  const recording = phase !== 'idle';
  const label = recording ? 'Cancel' : 'Tap to identify';
  return <ScrollView style={s.page} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: layout.pad, paddingBottom: 36 }}>
    <Header title={t('Identify a song')} />
    <View style={[s.center, { alignSelf: 'center', maxWidth: 440, gap: 17, flexGrow: 1, justifyContent: 'center',
      paddingVertical: layout.short ? 6 : 18 }]}>
      <Tap accessibilityLabel={t(label)} disabled={!online && !recording} onPress={() => void identify()} style={[s.center, {
        backgroundColor: c.soft, borderRadius: 110, width: 196, height: 196, borderWidth: 1, borderColor: c.soft }]}>
        <View style={[s.center, { backgroundColor: c.soft, borderRadius: 80, width: 155, height: 155 }]}>
          <View style={[s.center, { backgroundColor: c.accent, borderRadius: 70, width: 118, height: 118 }]}>
            {phase === 'recording' ? <Square size={32} fill={c.on} color={c.on} /> : <AudioLines color={c.on} size={54} />}
          </View>
        </View>
      </Tap>
      <T style={[s.heading, { textAlign: 'center' }]} accessibilityLiveRegion="polite">
        {result?.result?.title || t(phase === 'matching' ? 'Searching…' : phase === 'recording' ? 'Listening…' : result ? 'No matches' : 'What’s playing?')}
      </T>
      {result?.result?.artist && <T style={{ color: c.link }}>{result.result.artist}</T>}
      <T style={{ textAlign: 'center', color: c.secondary, lineHeight: 21, fontSize: 14 }}>
        {t(error || (!online ? 'You are offline' : 'KYUM will record 8 seconds of sound, send it for identification and delete the clip. Only record with permission.'))}
      </T>
      {error || !online ? <Button icon={Search} label="Find music" onPress={() => go({ tab: 'Search' })} /> :
        <Button icon={recording ? Square : Mic} tone="tile" label={label} onPress={() => void identify()} />}
    </View>
    <View style={{ marginTop: 20 }}>
      {tracks.map((track, index) => <TrackRow key={track.id} tracks={tracks} index={index} />)}
    </View>
  </ScrollView>;
}
