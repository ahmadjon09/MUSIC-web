import { useEffect, useState } from 'react';
import { FlatList, Keyboard, ScrollView, TextInput, View } from 'react-native';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { LinearGradient } from 'expo-linear-gradient';
import { ChevronRight, History, ListMusic, Play, Search as SearchIcon, Shuffle, TrendingUp, UserRound, X } from 'lucide-react-native';
import { api } from '../core/api';
import { chartsPath, useGenres, useSaved, useTracks } from '../core/catalogue';
import { uniqueTracks, type Artist, type Playlist, type Track } from '../core/model';
import { collection } from '../core/navigation';
import { play } from '../core/player';
import { searched, useStore } from '../core/store';
import { Busy, Button, Chips, Empty, Header, IconButton, RowButton, Section, T, Tap } from '../ui/controls';
import { s, useUI } from '../ui/theme';
import { TrackList } from '../ui/Tracks';

const swatches: [string, string][] = [
  ['#0b7563', '#0d443d'], ['#bb4862', '#902d57'], ['#7561a6', '#40376f'], ['#336db1', '#204472'],
  ['#9f5b2a', '#643222'], ['#485ba8', '#563156'], ['#497c58', '#2b4638'], ['#aa412e', '#712138'],
];
export function Genres({ count }: { count?: number }) {
  const { layout: { content }, t } = useUI();
  const genres = useGenres();
  const cols = content > 930 ? 5 : content > 684 ? 4 : content > 426 ? 3 : 2;
  const w = Math.floor((content - (cols - 1) * 12) / cols);
  if (genres.isPending) return <Busy />;
  if (genres.isError) return <Empty retry={() => void genres.refetch()} />;
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
    {genres.data.slice(0, count).map((genre, i) => <Tap key={genre.slug}
      onPress={() => collection(genre.name, `/genres/${encodeURIComponent(genre.slug)}?limit=30`)}>
      <LinearGradient colors={swatches[i % swatches.length]} start={{ x: 0, y: 1 }} end={{ x: 1, y: 0 }}
        style={{ width: w, minHeight: Math.max(83, w * .55), padding: 14, borderRadius: 17, overflow: 'hidden' }}>
        <View style={[s.center, { position: 'absolute', right: -16, bottom: -34, width: 98, height: 98, borderRadius: 49,
          backgroundColor: '#0005', borderColor: '#fff2', borderWidth: 1 }]}>
          {[80, 68, 56, 32].map(size => <View key={size} style={{ position: 'absolute', width: size, height: size, borderRadius: size / 2,
            backgroundColor: size === 32 ? '#fff5' : undefined, borderWidth: 1, borderColor: '#fff2' }} />)}
        </View>
        <T style={{ color: '#fff', fontSize: w > 150 ? 17 : 15, fontWeight: '700' }}>{t(genre.name)}</T>
      </LinearGradient>
    </Tap>)}
  </View>;
}

export function PlayActions({ tracks }: { tracks: Track[] }) {
  const { layout, c } = useUI();
  if (!tracks.length) return null;
  return <View style={[s.row, { gap: 12, paddingVertical: 12 }]}>
    <Button icon={Play} label="Play all" onPress={() => play(tracks)} style={{ flexGrow: 1 }} />
    {layout.content < 350 ? <IconButton icon={Shuffle} label="Shuffle" bg={c.tile} onPress={() => play(tracks, 0, true)} /> :
      <Button icon={Shuffle} tone="tile" label="Shuffle" style={{ flexGrow: 1 }} onPress={() => play(tracks, 0, true)} />}
  </View>;
}

function Results({ path, details, submit }: { path: string; details?: boolean; submit?: () => void }) {
  const query = useTracks(path);
  const { tracks } = query;
  const offline = useStore(s => !s.online);
  if (offline) return <Empty text="You are offline" />;
  if (query.isPending) return <Busy />;
  if (query.isError && !tracks.length) return <Empty retry={() => void query.refetch()} />;
  return <TrackList tracks={tracks} numbered={path === chartsPath} header={details ? <PlayActions tracks={tracks} /> : undefined}
    empty={<Empty text="No matches" />} onPick={submit && (i => { submit(); play(tracks, i); })}
    footer={query.isFetchingNextPage ? <Busy /> : query.isFetchNextPageError ? <Empty retry={() => void query.fetchNextPage()} /> : undefined}
    onMore={() => { if (!query.isFetching && query.hasNextPage && !query.isFetchNextPageError) void query.fetchNextPage(); }} />;
}

function PublicPlaylist({ path }: { path: string }) {
  const online = useStore(s => s.online);
  const query = useQuery({ queryKey: ['playlist', path], enabled: online, queryFn: ({ signal }) => api.request<Playlist>(path, { signal }) });
  if (!online) return <Empty text="You are offline" />;
  if (query.isPending) return <Busy />;
  if (query.isError) return <Empty retry={() => void query.refetch()} />;
  const tracks = uniqueTracks(query.data.tracks ?? []);
  return <TrackList tracks={tracks} header={<PlayActions tracks={tracks} />} />;
}

export function Collection({ title, path }: { title: string; path: string }) {
  const { layout, t } = useUI();
  return <View style={s.page}>
    <View style={{ paddingHorizontal: layout.pad }}><Header detail title={t(title)} /></View>
    {path.startsWith('/playlists/') ? <PublicPlaylist path={path} /> : <Results path={path} details />}
  </View>;
}

type GroupPage = { items: (Artist | Playlist)[]; next_cursor: string | null };
function Groups({ path, submit }: { path: string; submit: () => void }) {
  const { c, layout } = useUI();
  const query = useInfiniteQuery({
    queryKey: ['groups', path], initialPageParam: '',
    queryFn: ({ pageParam, signal }) => api.request<GroupPage>(path + (pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''), { signal }),
    getNextPageParam: (page, _pages, _previous, seen) => page.next_cursor && !seen.includes(page.next_cursor) ? page.next_cursor : undefined,
  });
  if (query.isPending) return <Busy />;
  if (query.isError) return <Empty retry={() => void query.refetch()} />;
  const groups = new Map(query.data.pages.flatMap(p => p.items).map(item => [item.id, item]));
  return <FlatList keyboardShouldPersistTaps="handled" style={s.flex} contentContainerStyle={{ paddingHorizontal: layout.pad, paddingBottom: 24 }}
    data={[...groups.values()]} keyExtractor={item => item.id} ListEmptyComponent={<Empty text="No matches" />}
    onEndReached={() => { if (query.hasNextPage && !query.isFetching) void query.fetchNextPage(); }}
    renderItem={({ item }) => {
      const artist = 'username' in item;
      const label = artist ? item.username : item.title;
      const id = encodeURIComponent(item.id);
      const Icon = artist ? UserRound : ListMusic;
      return <Tap style={[s.row, { minHeight: 68, gap: 14 }]} onPress={() => {
        submit(); collection(label, artist ? `/artists/${id}/tracks?limit=30` : `/playlists/${id}`);
      }}>
        <View style={[s.center, { width: 48, height: 48, backgroundColor: c.soft, borderRadius: artist ? 24 : 12 }]}><Icon color={c.link} size={21} /></View>
        <T numberOfLines={2} style={[s.strong, s.flex]}>{label}</T>
        <ChevronRight size={21} color={c.muted} />
      </Tap>;
    }} />;
}

const categories = ['Tracks', 'Artists', 'Playlists'] as const;
export function Search() {
  const { c, t, layout: { pad, short } } = useUI();
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [type, setType] = useState<typeof categories[number]>('Tracks');
  const online = useStore(s => s.online);
  const recent = useStore(s => s.library.searches);
  const saved = useSaved();
  useEffect(() => {
    const timeout = setTimeout(() => setQ(input.trim()), 290);
    return () => clearTimeout(timeout);
  }, [input]);
  const submit = () => {
    Keyboard.dismiss();
    if (online && input.trim()) searched(input.trim());
    setQ(input.trim());
  };
  const path = `/search?type=${type.toLowerCase()}&limit=24&q=${encodeURIComponent(q)}`;
  const label = t(online ? 'Search by title or artist' : 'Offline search');
  return <View style={s.page}>
    <View style={{ paddingHorizontal: pad, paddingBottom: 10, paddingTop: short ? 10 : 0 }}>
      {!short && <Header title={t('Search')} />}
      <View style={[s.row, { paddingLeft: 14, backgroundColor: c.tile, minHeight: 52, borderColor: c.line, borderWidth: 1, borderRadius: 17 }]}>
        <SearchIcon size={20} color={c.muted} />
        <TextInput value={input} onChangeText={setInput} placeholder={label} placeholderTextColor={c.muted} accessibilityLabel={label}
          autoCorrect={false} autoCapitalize="none" returnKeyType="search" maxLength={120} onSubmitEditing={submit} selectionColor={c.accent}
          style={[s.flex, { color: c.ink, fontSize: 16, padding: 12, outlineWidth: 0 }]} />
        {!!input && <IconButton label="Clear search" icon={X} size={20} color={c.muted} onPress={() => { setInput(''); setQ(''); }} />}
      </View>
      {online && !!input.trim() && <View style={{ marginTop: 10 }}><Chips choices={categories} value={type} onChange={setType} /></View>}
    </View>
    {!online ? <TrackList tracks={saved.filter(track => `${track.title} ${track.artist.username}`.toLowerCase().includes(input.trim().toLowerCase()))} /> :
      !input.trim() ? <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: 24 }}>
        {!!recent.length && <>
          <Section label="Recent searches" />
          {recent.slice(0, 4).map(term => <Tap key={term} style={[s.row, { minHeight: 48, gap: 14 }]} onPress={() => { setInput(term); setQ(term); }}>
            <History size={18} color={c.muted} /><T numberOfLines={1} style={s.flex}>{term}</T>
          </Tap>)}
        </>}
        <RowButton label="Charts" icon={TrendingUp} color={c.link} arrow onPress={() => collection('Charts', chartsPath)} />
        <Section label="Browse genres" />
        <Genres />
      </ScrollView> : input.trim() !== q ? <Busy /> : type === 'Tracks' ? <Results key={path} path={path} submit={submit} /> : <Groups key={path} path={path} submit={submit} />}
  </View>;
}
