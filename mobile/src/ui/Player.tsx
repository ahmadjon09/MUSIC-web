import { useMemo, useState } from 'react';
import { PanResponder, Platform, ScrollView, Share, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Slider from '@react-native-community/slider';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown, Ellipsis, ListMusic, ListPlus, Mic2, Pause, Play, Repeat1, Repeat2, RotateCw,
  Share2, Shuffle, SkipBack, SkipForward,
} from 'lucide-react-native';
import { api, SITE } from '../core/api';
import { time, type Track, type Lyrics as LyricsData } from '../core/model';
import { back, open } from '../core/navigation';
import { cycleRepeat, jump, seek, step, toggle, toggleShuffle, usePlayer } from '../core/player';
import { notify, useStore } from '../core/store';
import { Cover } from './Artwork';
import { Busy, Empty, IconButton, T, Tap } from './controls';
import { s, useUI } from './theme';
import { Like, Save, TrackInfo, TrackList } from './Tracks';

export async function share(track: Track) {
  const message = `${track.title} · ${track.artist.username}\n${SITE}/track/${track.id}`;
  try {
    if (Platform.OS === 'web' && !navigator.share) {
      await navigator.clipboard.writeText(message);
      notify('Link copied');
    } else await Share.share({ message });
  } catch { notify('Try again in a moment.'); }
}

function Transport({ mini = false }: { mini?: boolean }) {
  const { c, layout } = useUI();
  const { playing, loading, failed, repeat, shuffle } = usePlayer();
  const small = layout.width < 340 || layout.short;
  const diameter = mini ? 40 : small ? 60 : 70;
  return <View style={mini ? s.row : [s.between, { marginHorizontal: -6 }]}>
    {!mini && <IconButton icon={Shuffle} label={shuffle ? 'Shuffle on' : 'Shuffle off'} color={shuffle ? c.link : c.muted} onPress={toggleShuffle} />}
    {(!mini || layout.page >= 560) && <IconButton icon={SkipBack} label="Previous track" size={mini ? 22 : 28} fill onPress={() => step(-1)} />}
    <IconButton icon={failed ? RotateCw : playing ? Pause : Play} label={failed ? 'Retry' : loading ? 'Cancel' : playing ? 'Pause' : 'Play'}
      color={c.on} bg={c.accent} size={mini ? 21 : 31} diameter={diameter} fill={!failed} onPress={toggle} busy={loading} />
    <IconButton icon={SkipForward} label="Next track" fill size={mini ? 22 : 28} onPress={() => step(1)} />
    {!mini && <IconButton label={`Repeat ${repeat}`} icon={repeat === 'one' ? Repeat1 : Repeat2} color={repeat !== 'off' ? c.link : c.muted} onPress={cycleRepeat} />}
  </View>;
}

function Scrubber({ mini = false }: { mini?: boolean }) {
  const { t, c } = useUI();
  const elapsed = usePlayer(state => state.elapsed);
  const duration = usePlayer(state => state.duration);
  const [drag, setDrag] = useState<number>();
  if (mini) return <View style={{ height: 2, backgroundColor: c.line }}>
    <View style={{ height: 2, backgroundColor: c.accent, width: `${duration ? Math.min(100, elapsed / duration * 100) : 0}%` }} />
  </View>;
  const text = [s.caption, { color: c.muted }];
  return <View>
    <Slider minimumValue={0} maximumValue={duration || 1} value={drag ?? Math.min(elapsed, duration)}
      disabled={!duration} accessibilityLabel={t('Seek')} minimumTrackTintColor={c.accent} maximumTrackTintColor={c.muted + '66'}
      thumbTintColor={c.accent} style={{ height: 46, marginHorizontal: Platform.OS === 'android' ? -13 : 0 }}
      onValueChange={v => setDrag(v)} onSlidingComplete={v => { setDrag(undefined); seek(v); }} />
    <View style={[s.between, { marginTop: -6 }]}>
      <T style={text}>{time(drag ?? elapsed)}</T><T style={text}>{time(duration)}</T>
    </View>
  </View>;
}
const showPlayer = () => open({ kind: 'player' });
const showQueue = () => open({ kind: 'queue' });
function useSwipe(down: boolean) {
  return useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_e, { dx, dy }) => Math.abs(dx) < 22 && (down ? dy : -dy) > 12,
    onPanResponderRelease: (_e, { dy }) => {
      if ((down ? dy : -dy) > 38) down ? back() : showPlayer();
    },
  }).panHandlers, [down]);
}
export function MiniPlayer() {
  const { c, t, layout } = useUI();
  const track = usePlayer(state => state.track);
  const swipe = useSwipe(false);
  if (!track) return null;
  const wide = layout.page >= 700;
  return <View {...swipe} style={{ width: '100%', alignSelf: 'center', maxWidth: 1232, paddingHorizontal: layout.short ? 4 : 10, paddingVertical: 4 }}>
    <View style={{ borderRadius: 16, overflow: 'hidden', backgroundColor: c.tile, borderWidth: 1, borderColor: c.line }}>
      <View style={[s.row, { padding: layout.short ? 3 : 7 }]}>
        <Tap accessibilityLabel={`${t('Now playing')}: ${track.title}`} onPress={showPlayer} style={[s.row, s.flex, { minHeight: 48, gap: 11 }]}>
          <Cover id={track.id} size={wide ? 52 : 44} />
          <TrackInfo track={track} small={!wide} />
        </Tap>
        {layout.page >= 369 && <Like track={track} />}
        <Transport mini />
        {wide && <><Save track={track} /><IconButton label="Queue" icon={ListMusic} onPress={showQueue} /></>}
      </View>
      <Scrubber mini />
    </View>
  </View>;
}

export function Player() {
  const { c, t, layout: { splitPlayer, playerWidth, short, artwork, width } } = useUI();
  const track = usePlayer(state => state.track);
  const local = usePlayer(state => state.local);
  const swipe = useSwipe(true);
  if (!track) return null;
  const pad = width < 340 || (splitPlayer && width < 660) ? 14 : 24;
  return <View style={s.flex}>
    <LinearGradient colors={[c.soft, c.bg]} style={s.fill} />
    <View {...swipe} style={[s.between, { paddingHorizontal: 9, minHeight: short ? 50 : 66, alignSelf: 'center', width: '100%', maxWidth: playerWidth }]}>
      <IconButton icon={ChevronDown} label="Close" size={27} onPress={back} />
      <T style={[s.eyebrow, { color: local ? c.link : c.secondary }]}>{t(local ? 'Offline' : 'Now playing')}</T>
      <IconButton icon={Ellipsis} label="More options" onPress={() => open({ kind: 'song', track })} />
    </View>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center' }}>
      <View style={{ width: playerWidth, paddingHorizontal: pad, paddingTop: 8, paddingBottom: short ? 10 : 30,
        flexDirection: splitPlayer ? 'row' : 'column', alignItems: 'center', gap: short ? 14 : splitPlayer ? 40 : 30 }}>
        <Cover id={track.id} size={artwork} radius={24} priority />
        <View style={{ width: splitPlayer ? undefined : '100%', flex: splitPlayer ? 1 : undefined, gap: short ? 6 : 16 }}>
          <View style={[s.row, { gap: 10 }]}>
            <View style={[s.flex, { gap: 5 }]}>
              <T numberOfLines={2} style={splitPlayer ? { fontSize: 34, fontWeight: '800', letterSpacing: -1 } : short ? s.heading : s.title}>{track.title}</T>
              <T numberOfLines={1} style={{ color: c.secondary, fontSize: 16 }}>{track.artist.username}</T>
            </View>
            <Like track={track} />
          </View>
          <Scrubber key={track.id} />
          <Transport />
          <View style={[s.between, { marginHorizontal: -6, paddingTop: short ? 2 : 14 }]}>
            <Save track={track} />
            <IconButton icon={ListPlus} label="Add to playlist" color={c.secondary} onPress={() => open({ kind: 'add', track })} />
            <IconButton icon={Mic2} label="Lyrics" color={c.secondary} onPress={() => open({ kind: 'lyrics' })} />
            <IconButton icon={Share2} label="Share" color={c.secondary} onPress={() => void share(track)} />
            <IconButton icon={ListMusic} label="Queue" color={c.secondary} onPress={showQueue} />
          </View>
        </View>
      </View>
    </ScrollView>
  </View>;
}

export function Queue() {
  const tracks = usePlayer(state => state.queue);
  return <TrackList tracks={tracks} padded={false} onPick={index => { jump(index); back(); }} />;
}
export function Lyrics() {
  const { c } = useUI();
  const online = useStore(state => state.online);
  const id = usePlayer(state => state.track?.id);
  const elapsed = usePlayer(state => state.elapsed);
  const query = useQuery({ queryKey: ['lyrics', id], enabled: !!id && online,
    queryFn: ({ signal }) => api.request<LyricsData>(`/lyrics/${id}`, { signal }) });
  if (!online && !query.data) return <Empty text="You are offline" />;
  if (query.isPending) return <Busy />;
  if (query.isError) return <Empty retry={() => void query.refetch()} />;
  const { lines, plain } = query.data;
  if (!lines.length) return plain ? <T selectable style={s.heading}>{plain}</T> : <Empty text="No lyrics for this song." />;
  return <View style={{ gap: 4 }}>{lines.map(({ t, text }, i) => {
    const active = t !== null && elapsed >= t && elapsed < (lines[i + 1]?.t ?? Infinity);
    const line = <T style={[s.heading, { color: active ? c.link : c.secondary, lineHeight: 30 }]}>{text}</T>;
    return t === null ? <View key={i}>{line}</View> : <Tap key={i} style={{ minHeight: 48, justifyContent: 'center' }} onPress={() => seek(t)}>{line}</Tap>;
  })}</View>;
}
