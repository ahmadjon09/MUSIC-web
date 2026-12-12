import { FlatList, View } from 'react-native';
import { Download, EllipsisVertical, FolderHeart, Plus, Search } from 'lucide-react-native';
import { useSaved } from '../core/catalogue';
import { megabytes, type PlaylistLocal } from '../core/model';
import { go, open, type Shelf } from '../core/navigation';
import { useStore } from '../core/store';
import { Cover } from '../ui/Artwork';
import { Button, Chips, Empty, Header, IconButton, T, Tap } from '../ui/controls';
import { s, useUI } from '../ui/theme';
import { TrackList } from '../ui/Tracks';
import { PlayActions } from './Discover';

function PlaylistRow({ item }: { item: PlaylistLocal }) {
  const { c, t } = useUI();
  return <View style={[s.row, { gap: 6, minHeight: 80 }]}>
    <Tap style={[s.flex, s.row, { gap: 14 }]} onPress={() => go({ tab: 'Library', shelf: 'Playlists', id: item.id })}>
      {item.trackIds.length ? <Cover id={item.trackIds[0]} size={60} /> : <View style={[s.center, { width: 60, height: 60, backgroundColor: c.soft, borderRadius: 12 }]}>
        <FolderHeart size={24} color={c.link} />
      </View>}
      <View style={[s.flex, { gap: 5 }]}>
        <T style={s.strong} numberOfLines={1}>{item.name}</T>
        <T style={[s.caption, { color: c.muted }]}>{t('Tracks')} · {item.trackIds.length}</T>
      </View>
    </Tap>
    <IconButton label="More options" icon={EllipsisVertical} onPress={() => open({ kind: 'playlist', playlist: item })} />
  </View>;
}

const shelves: Shelf[] = ['Downloads', 'Liked songs', 'Playlists', 'History'];
export function Library({ shelf = 'Downloads', id }: { shelf?: Shelf; id?: string }) {
  const { c, t, layout: { pad } } = useUI();
  const library = useStore(s => s.library);
  const downloads = useStore(s => s.downloads);
  const saved = useSaved();
  const total = Object.values(downloads).reduce((sum, item) => sum + item.bytes, 0);
  const playlist = library.playlists.find(p => p.id === id);
  const tracks = playlist ? playlist.trackIds.map(key => library.tracks[key] ?? downloads[key]?.track).filter(Boolean)
    : shelf === 'History' ? library.recent : shelf === 'Downloads' ? saved : library.liked;
  const playlists = shelf === 'Playlists' && !playlist;
  const find = <Button label="Find music" icon={Search} onPress={() => go({ tab: 'Search' })} />;
  return <View style={s.page}>
    <View style={{ paddingHorizontal: pad, paddingBottom: 6 }}>
      <Header title={playlist?.name ?? t('Your library')} detail={!!playlist}>
        <IconButton label={playlist ? 'More options' : 'New playlist'} icon={playlist ? EllipsisVertical : Plus}
          bg={c.tile} diameter={40} onPress={() => open({ kind: 'playlist', playlist })} />
      </Header>
      {!playlist && <Chips choices={shelves} value={shelf} onChange={next => go({ tab: 'Library', shelf: next })} />}
    </View>
    {playlists ? <FlatList data={library.playlists} keyExtractor={item => item.id} style={s.flex} contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: 24 }}
      ListHeaderComponent={<Button style={{ marginVertical: 16 }} icon={Plus} label="New playlist" onPress={() => open({ kind: 'playlist' })} />}
      ListEmptyComponent={<Empty icon={FolderHeart} />} renderItem={({ item }) => <PlaylistRow item={item} />} /> :
      <TrackList key={shelf + id} playlist={playlist} tracks={tracks}
        header={<>
          {shelf === 'Downloads' && total > 0 && <View style={[s.row, { gap: 7, marginTop: 10 }]}>
            <Download size={16} color={c.link} /><T style={[s.caption, { color: c.secondary }]}>{t('Tracks')}: {saved.length} · {megabytes(total)}</T>
          </View>}
          <PlayActions tracks={tracks} />
        </>}
        empty={shelf === 'Downloads' ? <Empty icon={Download} text="Save music here to listen without internet.">{find}</Empty> : <Empty>{find}</Empty>} />}
  </View>;
}
