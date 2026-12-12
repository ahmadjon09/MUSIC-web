import { memo, useState } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import { UserRound } from 'lucide-react-native';
import { initialsOf } from '../../../client/src/lib/account';
import { api, mediaHeaders } from '../core/api';
import { useStore } from '../core/store';
import { T } from './controls';
import { s, useUI } from './theme';

const sleeves = [
  require('../../assets/drive.webp'), require('../../assets/dunes.webp'), require('../../assets/bloom.webp'),
  require('../../assets/haze.webp'), require('../../assets/silk.webp'), require('../../assets/keys.webp'),
  require('../../assets/orbit.webp'), require('../../assets/rose.webp'), require('../../assets/blue.webp'),
];
function sleeve(id: string) {
  const seed = [...id].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261);
  return sleeves[(seed >>> 0) % sleeves.length];
}

export const Cover = memo(function Cover({ id, size, radius, priority }: { id: string; size: number; radius?: number; priority?: boolean }) {
  const { c } = useUI();
  const unmetered = useStore(state => state.unmetered);
  const [failed, setFailed] = useState('');
  const uri = api.cover(id, size <= 72 ? 'sm' : size > 215 && unmetered ? 'lg' : 'md');
  const fallback = sleeve(id);
  return <Image accessible={false} source={uri && uri !== failed ? { uri, headers: mediaHeaders } : fallback}
    onError={() => setFailed(uri ?? '')} placeholder={fallback} placeholderContentFit="cover" contentFit="cover"
    priority={priority ? 'high' : 'normal'} cachePolicy="memory-disk" recyclingKey={id} transition={120}
    style={{ width: size, height: size, backgroundColor: c.tile, borderRadius: radius ?? (size < 100 ? 10 : 16) }} />;
});

export function Avatar({ size = 38 }: { size?: number }) {
  const { c } = useUI();
  const user = useStore(state => state.auth?.user);
  return <View style={[s.center, { width: size, height: size, backgroundColor: c.soft, borderRadius: size / 2, overflow: 'hidden' }]}>
    {user ? <T style={{ fontWeight: '700', fontSize: size * .36, color: c.link }}>{initialsOf(user.display_name)}</T>
      : <UserRound size={size * .53} color={c.link} strokeWidth={2.1} />}
    {user?.has_photo && user.avatar_url.startsWith(`/api/v1/profile/photo/${user.id}/`) &&
      <Image source={{ uri: api.base + user.avatar_url, headers: mediaHeaders }} cachePolicy="memory" style={s.fill} />}
  </View>;
}

export function Brand({ small = false }: { small?: boolean }) {
  const { c } = useUI();
  return <View style={[s.row, { gap: 10 }]}>
    <View style={[s.row, s.center, { gap: 2.5, width: 36, height: 36, borderRadius: 12, backgroundColor: c.accent }]}>
      {[7, 16, 24, 14, 7].map((height, i) => <View key={i} style={{ height, width: 2.7, borderRadius: 2, backgroundColor: c.on }} />)}
    </View>
    {!small && <T maxFontSizeMultiplier={1.25} style={{ fontWeight: '900', fontSize: 24, letterSpacing: -.9 }}>KYUM</T>}
  </View>;
}
