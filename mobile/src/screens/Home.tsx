import { useMemo } from 'react';
import { Genres } from './Discover';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { AudioLines, CloudMoon, Crosshair, Download, Headphones, MoonStar, Play, Search, Shuffle, Zap } from 'lucide-react-native';
import { chartsPath, moods, moodTracks, usePicks, useSaved, useTracks } from '../core/catalogue';
import type { Track } from '../core/model';
import { collection, downloads, go } from '../core/navigation';
import { play } from '../core/player';
import { refresh, useStore } from '../core/store';
import { Avatar, Brand } from '../ui/Artwork';
import { Button, Busy, Empty, IconButton, Section, T, Tap } from '../ui/controls';
import { s, useUI } from '../ui/theme';
import { ShelfRow, TrackRow } from '../ui/Tracks';

const search = () => go({ tab: 'Search' });
const charts = () => collection('Charts', chartsPath);
function Welcome() {
  const { t, layout: { rail, short, narrow } } = useUI();
  const name = useStore(state => state.auth?.user.display_name);
  const hour = new Date().getHours();
  const greeting = t(hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
  return <View style={[s.between, { minHeight: short ? 60 : rail ? 90 : 74 }]}>
    {rail ? <T style={[s.title, s.flex]} numberOfLines={1}>{greeting}{name ? `, ${name}` : ''}</T> : <Brand />}
    <View style={[s.row, { gap: narrow ? 0 : 4 }]}>
      <IconButton icon={Search} label="Search" onPress={search} size={23} />
      {!narrow && <IconButton icon={Download} label="Downloads" onPress={downloads} size={21} />}
      <Tap accessibilityLabel={t('Profile')} onPress={() => go({ tab: 'Profile' })} style={[s.center, { width: 48, height: 48, marginRight: -5 }]}>
        <Avatar />
      </Tap>
    </View>
  </View>;
}

function Hero({ tracks }: { tracks: Track[] }) {
  const { t, layout: { narrow, heroHeight, content, short } } = useUI();
  const online = useStore(state => state.online);
  const list = tracks.length > 0;
  const inset = narrow ? 16 : content < 480 ? 21 : 34;
  const size = Math.min(52, Math.max(26, Math.round(content * .091)));
  return <View style={{ flex: 1, minWidth: 0, borderRadius: narrow ? 22 : 26, overflow: 'hidden', backgroundColor: '#092d26' }}>
    <Image source={require('../../assets/listening-room.jpg')} contentFit="cover" contentPosition="right center" style={s.fill} />
    <LinearGradient colors={['#031a17ee', '#04241ec9', '#07362d19', '#00171200']} locations={[0, .35, .72, 1]}
      start={{ x: 0, y: 1 }} end={{ x: 1, y: .65 }} style={s.fill} />
    <View style={{ alignItems: 'flex-start', minHeight: heroHeight, justifyContent: 'center', padding: inset,
      gap: short ? 10 : content < 480 ? 15 : 22 }}>
      <View style={[s.row, { gap: 7 }]}>
        <AudioLines size={18} color="#77f2d2" strokeWidth={2.7} />
        <T style={[s.eyebrow, { color: '#88fadd', letterSpacing: 2 }]}>{t(online ? 'Daily mix' : 'Offline')}</T>
      </View>
      <T accessibilityRole="header" maxFontSizeMultiplier={1.3} style={{ color: '#fff', fontSize: size, letterSpacing: -size * .045,
        lineHeight: Math.round(size * 1.08), fontWeight: '900', maxWidth: '87%' }}>{t('A sound for every mood.')}</T>
      <View style={[s.row, { gap: 8, marginTop: 2 }]}>
        <Button label={list ? 'Listen now' : 'Find music'} tone="hero" icon={list ? Play : Search} onPress={() => list ? play(tracks) : search()} />
        {list && <IconButton icon={Shuffle} size={19} diameter={44} label="Shuffle" bg="#ffffff24" color="#fff" onPress={() => play(tracks, 0, true)} />}
      </View>
    </View>
    <View pointerEvents="none" style={[s.fill, { borderColor: '#b6fff034', borderWidth: 1, borderRadius: narrow ? 22 : 26 }]} />
  </View>;
}

const moodIcons = [CloudMoon, Zap, Crosshair, MoonStar];
const colors = ['#77c6ff', '#ffbc77', '#71e1bd', '#c9abff'];
function MoodRow({ tracks }: { tracks: Track[] }) {
  const { c, t, dark, layout: { pad, content } } = useUI();
  const wide = content > 540;
  return <View style={{ marginTop: 17 }}><ScrollView horizontal showsHorizontalScrollIndicator={false}
    contentContainerStyle={{ gap: wide ? 14 : 9, paddingHorizontal: pad, flexGrow: 1 }}>
    {moods.map(({ name, genres }, i) => {
      const Icon = moodIcons[i];
      return <Tap key={name} accessibilityLabel={`${t(name)} · ${t('Shuffle')}`}
        onPress={() => play(moodTracks(tracks, genres), 0, true)}
        style={[s.row, s.center, { flexGrow: 1, minHeight: 48, gap: 8, backgroundColor: c.tile, borderWidth: 1,
          borderColor: c.line, paddingHorizontal: 15, borderRadius: wide ? 16 : 24 }]}>
        <Icon size={19} color={dark ? colors[i] : ['#286493', '#a54313', '#08785a', '#66439b'][i]} />
        <T style={{ fontSize: 14, fontWeight: '600' }}>{t(name)}</T>
      </Tap>;
    })}
  </ScrollView></View>;
}

export function Home() {
  const { c, layout: { pad, content } } = useUI();
  const online = useStore(s => s.online);
  const recent = useStore(s => s.library.recent);
  const saved = useSaved();
  const query = useTracks(chartsPath);
  const picks = usePicks();
  const tracks = online ? query.tracks : saved;
  const first = useMemo(() => tracks.slice(0, 14), [tracks]);
  const wide = content > 940 && tracks.length >= 4;
  const update = () => {
    if (!online) return;
    void query.refetch();
    if (useStore.getState().auth) void picks.refetch();
    void refresh();
  };
  return <ScrollView style={s.page} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 30 }}
    refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={update} colors={[c.accent]} progressBackgroundColor={c.panel} />}>
    <View style={{ paddingHorizontal: pad }}>
      <Welcome />
      <View style={{ flexDirection: 'row', gap: 18 }}>
        <Hero tracks={tracks} />
        {wide && <View style={{ width: 324, backgroundColor: c.panel, borderWidth: 1, borderColor: c.line, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 10 }}>
          <Section label={online ? 'Charts' : 'Downloads'} onPress={online ? charts : downloads} />
          {tracks.slice(0, 4).map((track, index) => <TrackRow key={track.id} tracks={tracks} index={index} compact numbered />)}
        </View>}
      </View>
    </View>
    {tracks.length > 0 && <MoodRow tracks={tracks} />}
    {online && !!picks.data?.length && <ShelfRow title="Picked for you" tracks={picks.data} />}
    {online && query.isPending ? <Busy /> : online && query.isError ? <Empty retry={update} /> :
      <ShelfRow title={online ? 'Trending now' : 'Downloads'} tracks={first} more={online ? charts : downloads} />}
    {!online && !saved.length && <Empty text="Save music here to listen without internet." icon={Headphones} />}
    {online && !!recent.length && <ShelfRow title="Recently played" tracks={recent} more={() => go({ tab: 'Library', shelf: 'History' })} />}
    {online && !wide && tracks.length > 0 && <View style={{ paddingHorizontal: pad, marginTop: 17 }}>
      <Section label="Charts" onPress={charts} />
      {tracks.slice(0, 7).map((track, index) => <TrackRow key={track.id} tracks={tracks} index={index} numbered />)}
    </View>}
    {online && wide && <View style={{ paddingHorizontal: pad }}>
      <Section label="Genres" onPress={search} />
      <Genres count={5} />
    </View>}
  </ScrollView>;
}
