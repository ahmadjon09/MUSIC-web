import { useState } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Download, Heart, ListMusic, ListPlus, Plus, Share2, Trash2, UserRound, X } from 'lucide-react-native';
import { cancel, discard, download, useTransfers } from '../core/downloads';
import { megabytes, type PlaylistLocal, type Track } from '../core/model';
import { back, closeSheets, collection, go, replaceSheet, type Sheet, useNav } from '../core/navigation';
import { enqueue, usePlayer } from '../core/player';
import { like, playlist, removePlaylist, useStore } from '../core/store';
import { AccountForm } from '../screens/Profile';
import { Cover } from './Artwork';
import { Button, Field, IconButton, RowButton, T, Tap } from './controls';
import { Lyrics, Player, Queue, share } from './Player';
import { s, useUI } from './theme';
import { TrackInfo } from './Tracks';

export function Toast() {
  const { c, t } = useUI();
  const message = useStore(state => state.message);
  return message ? <View pointerEvents="none" style={{ position: 'absolute', top: 14, paddingHorizontal: 20, alignSelf: 'center', maxWidth: 550 }}>
    <T accessibilityLiveRegion="polite" style={{ fontWeight: '600', color: c.bg, backgroundColor: c.ink, paddingVertical: 13,
      paddingHorizontal: 18, textAlign: 'center', borderRadius: 20, overflow: 'hidden' }}>{t(message)}</T>
  </View> : null;
}

function Options({ track, list }: { track: Track; list?: PlaylistLocal }) {
  const { c } = useUI();
  const active = useStore(state => state.library.likes[track.id] !== undefined);
  const saved = useStore(state => state.downloads[track.id]);
  const progress = useTransfers(state => state[track.id]);
  return <View>
    <View style={[s.row, { gap: 13, marginBottom: 16 }]}>
      <Cover id={track.id} size={58} /><TrackInfo track={track} />
    </View>
    <RowButton icon={Heart} color={active ? c.link : undefined} label={active ? 'Remove from your likes' : 'Add to your likes'} onPress={() => { like(track); back(); }} />
    <RowButton label={saved ? 'Remove download' : progress != null ? 'Cancel' : 'Download for offline'} icon={saved ? Trash2 : Download}
      extra={saved ? megabytes(saved.bytes) : progress != null ? `${progress}%` : undefined} onPress={() => {
        if (saved) return replaceSheet({ kind: 'remove', track });
        if (progress != null) cancel(track.id); else download(track);
        back();
      }} />
    <RowButton icon={ListMusic} label="Add to queue" onPress={() => { enqueue(track); back(); }} />
    <RowButton icon={ListPlus} label="Add to playlist" onPress={() => replaceSheet({ kind: 'add', track })} />
    {!!track.artist.id && <RowButton icon={UserRound} label="Show artist" onPress={() => collection(track.artist.username, `/artists/${encodeURIComponent(track.artist.id)}/tracks?limit=30`)} />}
    <RowButton icon={Share2} label="Share" onPress={() => void share(track)} />
    {list && <RowButton label="Remove from playlist" icon={Trash2} color={c.danger} onPress={() => { removePlaylist(list, track.id); back(); }} />}
  </View>;
}
function PickList({ track }: { track: Track }) {
  const { c } = useUI();
  const lists = useStore(s => s.library.playlists);
  return <View>
    <Button icon={Plus} label="New playlist" onPress={() => replaceSheet({ kind: 'playlist', track })} />
    {lists.map(list => {
      const contains = list.trackIds.includes(track.id);
      return <Tap key={list.id} style={[s.row, { gap: 12, minHeight: 58 }]} disabled={contains}
        onPress={() => { playlist(list.name, [track], list); back(); }}>
        {contains ? <Check size={20} color={c.link} /> : <ListMusic size={20} color={c.secondary} />}
        <T style={s.flex} numberOfLines={2}>{list.name}</T>
      </Tap>;
    })}
  </View>;
}
function EditList({ list, track }: { list?: PlaylistLocal; track?: Track }) {
  const [name, setName] = useState(list?.name ?? '');
  const [confirm, setConfirm] = useState(false);
  return <View style={{ gap: 16 }}>
    <Field label="Playlist name" value={name} onChangeText={setName} maxLength={80} />
    <Button label="Save" disabled={!name.trim()} onPress={() => {
      playlist(name, track ? [track] : [], list);
      if (list || track) back(); else go({ tab: 'Library', shelf: 'Playlists' });
    }} />
    {list && <Button label={confirm ? 'Confirm' : 'Delete playlist'} icon={Trash2} tone={confirm ? 'danger' : 'tile'} onPress={() => {
      if (!confirm) return setConfirm(true);
      removePlaylist(list);
      go({ tab: 'Library', shelf: 'Playlists' });
    }} />}
  </View>;
}
function contents(sheet: Sheet) {
  switch (sheet.kind) {
    case 'account': return { title: sheet.form, node: <AccountForm key={sheet.form} action={sheet.form} /> };
    case 'playlist': return { title: sheet.playlist ? 'Rename playlist' : 'New playlist', node: <EditList list={sheet.playlist} track={sheet.track} /> };
    case 'add': return { title: 'Add to playlist', node: <PickList track={sheet.track} /> };
    case 'remove': return { title: 'Remove download', node: <View style={{ gap: 16 }}>
      <T>{sheet.track.title} · {sheet.track.artist.username}</T>
      <Button tone="danger" label="Remove download" onPress={() => {
        if (usePlayer.getState().track?.id === sheet.track.id && usePlayer.getState().local) closeSheets(); else back();
        void discard(sheet.track.id);
      }} />
      <Button tone="tile" label="Cancel" onPress={back} />
    </View> };
    case 'lyrics': return { title: 'Lyrics', node: <Lyrics /> };
    case 'song': return { title: 'More options', node: <Options track={sheet.track} list={sheet.playlist} /> };
    case 'queue': return { title: 'Queue', node: <Queue /> };
    case 'player': return { title: '', node: <Player /> };
  }
}

export function Sheets() {
  const sheet = useNav(state => state.sheets.at(-1));
  const { c, t, layout } = useUI();
  const inset = useSafeAreaInsets();
  if (!sheet) return null;
  const full = sheet.kind === 'player';
  const raised = layout.width >= 700;
  const { node, title } = contents(sheet);
  return <Modal visible transparent animationType={full ? 'slide' : 'fade'} navigationBarTranslucent statusBarTranslucent onRequestClose={() => { back(); }}>
    <View style={[s.flex, { backgroundColor: full ? c.bg : '#000a', paddingTop: inset.top, paddingLeft: inset.left, paddingRight: inset.right,
      justifyContent: raised && !full ? 'center' : 'flex-end', paddingBottom: full ? inset.bottom : 0 }]}>
      {!full && <Tap style={s.fill} onPress={back} accessibilityLabel={t('Close')} />}
      {full ? node : <View style={{ alignSelf: 'center', width: '100%', maxWidth: 560, height: sheet.kind === 'queue' ? '86%' : undefined,
        maxHeight: layout.short ? '100%' : '93%', borderTopLeftRadius: 26, borderTopRightRadius: 26, borderRadius: raised ? 26 : 0,
        backgroundColor: c.panel, paddingHorizontal: layout.narrow ? 16 : 22, paddingBottom: 20 + inset.bottom }}>
        <View style={[s.between, { minHeight: 70, gap: 5, marginRight: -8 }]}>
          <T accessibilityRole="header" numberOfLines={2} style={[s.heading, s.flex]}>{t(title)}</T>
          <IconButton label="Close" onPress={back} icon={X} size={21} color={c.secondary} />
        </View>
        {sheet.kind === 'queue' ? node : <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">{node}</ScrollView>}
      </View>}
      <Toast />
    </View>
  </Modal>;
}
