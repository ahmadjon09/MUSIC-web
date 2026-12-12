import { memo, useCallback, type ReactElement } from 'react';
import { FlatList, View } from 'react-native';
import { CheckCircle2, CircleArrowDown, EllipsisVertical, Heart, Pause, Play } from 'lucide-react-native';
import { cancel, download, useTransfers } from '../core/downloads';
import { time, type PlaylistLocal, type Track } from '../core/model';
import { open } from '../core/navigation';
import { play, toggle, usePlayer } from '../core/player';
import { like, useStore } from '../core/store';
import { Cover } from './Artwork';
import { Empty, IconButton, Section, T, Tap } from './controls';
import { s, useUI } from './theme';

export function Like({ track }: { track: Track }) {
  const { c } = useUI();
  const active = useStore(state => state.library.likes[track.id] !== undefined);
  return <IconButton label={active ? 'Remove from your likes' : 'Add to your likes'} icon={Heart}
    onPress={() => like(track)} size={21} color={active ? c.link : c.secondary} fill={active} />;
}
export function Save({ track }: { track: Track }) {
  const { c, t } = useUI();
  const saved = useStore(state => !!state.downloads[track.id]);
  const progress = useTransfers(state => state[track.id]);
  if (progress != null) return <Tap onPress={() => cancel(track.id)} accessibilityLabel={t('Cancel')} style={[s.center, { width: 48, height: 48 }]}>
    <T style={{ fontSize: 12, color: c.link }}>{progress}%</T>
  </Tap>;
  return <IconButton label={saved ? 'Remove download' : 'Download'} size={21} icon={saved ? CheckCircle2 : CircleArrowDown}
    color={saved ? c.link : c.secondary} onPress={() => saved ? open({ kind: 'remove', track }) : download(track)} />;
}

type TrackProps = { tracks: Track[]; index: number; onPick?: (index: number) => void };
function choose({ tracks, index, onPick }: TrackProps) {
  if (onPick) return onPick(index);
  if (usePlayer.getState().track?.id === tracks[index].id) toggle();
  else play(tracks, index);
}

export function TrackInfo({ track, active, small }: { track: Track; active?: boolean; small?: boolean }) {
  const { c } = useUI();
  return <View style={[s.flex, { gap: 4 }]}>
    <T numberOfLines={1} style={[s.strong, { color: active ? c.link : c.ink, fontSize: small ? 14 : 15 }]}>{track.title}</T>
    <T numberOfLines={1} style={{ color: c.muted, fontSize: small ? 12 : 13 }}>{track.artist.username}</T>
  </View>;
}

export const TrackRow = memo(function TrackRow(props: TrackProps & { numbered?: boolean; playlist?: PlaylistLocal; compact?: boolean }) {
  const { tracks, index, playlist, numbered } = props;
  const track = tracks[index];
  const { c, t, layout } = useUI();
  const active = usePlayer(state => state.track?.id === track.id);
  const playing = usePlayer(state => state.playing && state.track?.id === track.id);
  const compact = props.compact || layout.narrow;
  const menu = () => open({ kind: 'song', track, playlist });
  return <View style={[s.row, { minHeight: 68 }]}>
    <Tap onPress={() => choose(props)} onLongPress={menu} accessibilityLabel={`${t(playing ? 'Pause' : 'Play')}: ${track.title}, ${track.artist.username}`}
      style={[s.row, s.flex, { gap: compact ? 10 : 13, minHeight: 62, paddingVertical: 5 }]}>
      {numbered && layout.content >= 320 && <T style={{ color: active ? c.link : c.muted, fontSize: 13, textAlign: 'center', width: 20, fontVariant: ['tabular-nums'] }}>{index + 1}</T>}
      <View>
        <Cover id={track.id} size={compact ? 44 : 50} />
        {active && <View style={[s.fill, s.center, { backgroundColor: '#0008', borderRadius: 10 }]}>
          {playing ? <Pause color="#fff" fill="#fff" size={18} /> : <Play color="#fff" fill="#fff" size={18} />}
        </View>}
      </View>
      <TrackInfo track={track} active={active} small={compact} />
      {layout.content >= 520 && !compact && track.duration_ms > 0 && <T style={[s.caption, { marginRight: 18, color: c.muted }]}>{time(track.duration_ms / 1000)}</T>}
    </Tap>
    {layout.content >= 410 && !props.compact && <Like track={track} />}
    <Save track={track} />
    <View style={{ marginRight: -9 }}><IconButton label="More options" icon={EllipsisVertical} size={21} color={c.secondary} onPress={menu} /></View>
  </View>;
});

const Album = memo(function Album(props: TrackProps) {
  const track = props.tracks[props.index];
  const { c, t, layout: { card } } = useUI();
  const active = usePlayer(state => state.track?.id === track.id);
  const playing = usePlayer(state => state.playing && state.track?.id === track.id);
  return <Tap style={{ width: card, gap: 10 }} accessibilityLabel={`${t(playing ? 'Pause' : 'Play')}: ${track.title}, ${track.artist.username}`}
    onLongPress={() => open({ kind: 'song', track })} onPress={() => choose(props)}>
    <View>
      <Cover id={track.id} size={card} radius={15} />
      <View style={[s.center, { position: 'absolute', bottom: 9, right: 9, width: 32, height: 32, borderRadius: 17,
        backgroundColor: active ? c.accent : '#111a', borderWidth: 1, borderColor: '#ffffff38' }]}>
        {playing ? <Pause size={14} color={c.on} fill={c.on} /> : <Play size={14} color={active ? c.on : '#fff'} fill={active ? c.on : '#fff'} />}
      </View>
    </View>
    <TrackInfo track={track} active={active} small />
  </Tap>;
});
const keyOf = (track: Track) => track.id;
export function ShelfRow({ title, tracks, more }: { title: string; tracks: Track[]; more?: () => void }) {
  const { layout: { pad, card, columns } } = useUI();
  const row = useCallback(({ index }: { index: number }) => <Album tracks={tracks} index={index} />, [tracks]);
  if (!tracks.length) return null;
  return <View style={{ marginTop: 14 }}>
    <View style={{ paddingHorizontal: pad }}><Section label={title} onPress={more} /></View>
    <FlatList horizontal showsHorizontalScrollIndicator={false} keyExtractor={keyOf} renderItem={row} data={tracks}
      initialNumToRender={columns + 2} windowSize={4} snapToInterval={card + 14} decelerationRate="fast"
      contentContainerStyle={{ paddingHorizontal: pad, gap: 14 }} />
  </View>;
}

export function TrackList({ tracks, playlist, numbered, header, empty, footer, onPick, onMore, padded = true }: {
  tracks: Track[]; playlist?: PlaylistLocal; numbered?: boolean; header?: ReactElement; empty?: ReactElement;
  footer?: ReactElement; onPick?: (index: number) => void; onMore?: () => void; padded?: boolean;
}) {
  const { layout } = useUI();
  const renderItem = useCallback(({ index }: { index: number }) => <TrackRow {...{ tracks, index, playlist, numbered, onPick }} />,
    [tracks, playlist, numbered, onPick]);
  return <FlatList style={s.flex} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}
    data={tracks} renderItem={renderItem} keyExtractor={keyOf} onEndReached={onMore} onEndReachedThreshold={.5}
    initialNumToRender={14} maxToRenderPerBatch={10} windowSize={7} contentContainerStyle={{ paddingHorizontal: padded ? layout.pad : 4, paddingBottom: 24 }}
    ListHeaderComponent={header} ListEmptyComponent={empty ?? <Empty />} ListFooterComponent={footer} />;
}
