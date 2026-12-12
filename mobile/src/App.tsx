import { useCallback, useEffect, useState } from 'react';
import { AppState, BackHandler, Linking, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { AudioLines, Home as HomeIcon, LibraryBig, RotateCw, Search as SearchIcon, UserRound, type LucideIcon } from 'lucide-react-native';
import { vault } from './core/device';
import { isListenUrl } from './core/intents';
import { back, go, useNav, type Screen, type Tab } from './core/navigation';
import { boot, foreground, network, useStore } from './core/store';
import { Collection, Search } from './screens/Discover';
import { Home } from './screens/Home';
import { Library } from './screens/Library';
import { Listen } from './screens/Listen';
import { Profile } from './screens/Profile';
import { Brand } from './ui/Artwork';
import { MiniPlayer } from './ui/Player';
import { Button, Busy, T, Tap } from './ui/controls';
import { Sheets, Toast } from './ui/Sheets';
import { s, UIProvider, useUI } from './ui/theme';

SplashScreen.preventAutoHideAsync().catch(() => undefined);
const client = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000, refetchOnWindowFocus: false, refetchOnReconnect: false } },
});

const tabs: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: 'Home', label: 'Home', icon: HomeIcon },
  { id: 'Search', label: 'Search', icon: SearchIcon },
  { id: 'Listen', label: 'Listen', icon: AudioLines },
  { id: 'Library', label: 'Library', icon: LibraryBig },
  { id: 'Profile', label: 'Profile', icon: UserRound },
];
const activeTab = () => useNav(state => state.pages.at(-1)!.tab);

function TabBar() {
  const { c, t } = useUI();
  const tab = activeTab();
  return <View style={[s.row, { borderTopWidth: 1, borderColor: c.line, backgroundColor: c.panel, paddingHorizontal: 3 }]}>
    {tabs.map(({ id, icon: Icon, label }) => {
      const active = tab === id;
      return <Tap key={id} accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={t(label)}
        onPress={() => go({ tab: id } as Screen)} style={[s.center, { flex: 1, minHeight: 55, paddingVertical: 5, gap: 2 }]}>
        <View style={[s.center, { minWidth: 54, paddingVertical: 3, borderRadius: 15, backgroundColor: active ? c.soft : undefined }]}>
          <Icon size={21} color={active ? c.link : c.secondary} strokeWidth={active ? 2.4 : 2.1} />
        </View>
        <T maxFontSizeMultiplier={1.35} style={{ fontSize: 10.5, fontWeight: active ? '700' : '500', color: active ? c.link : c.secondary }}>{t(label)}</T>
      </Tap>;
    })}
  </View>;
}

function Rail() {
  const { c, t, layout } = useUI();
  const tab = activeTab();
  const wide = layout.side > 100;
  return <View style={{ width: layout.side, backgroundColor: c.panel, borderRightWidth: 1, borderColor: c.line, paddingVertical: 18 }}>
    <View style={{ alignItems: wide ? 'flex-start' : 'center', paddingHorizontal: wide ? 24 : 0, minHeight: 52 }}><Brand small={!wide} /></View>
    <View style={{ gap: 4, marginTop: 22, paddingHorizontal: wide ? 12 : 8 }}>
      {tabs.map(({ id, icon: Icon, label }) => {
        const active = tab === id;
        return <Tap key={id} accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={t(label)}
          onPress={() => go({ tab: id } as Screen)}
          style={[s.row, s.center, { minHeight: 49, gap: 13, borderRadius: 14, backgroundColor: active ? c.soft : undefined,
            justifyContent: wide ? 'flex-start' : 'center', paddingHorizontal: wide ? 14 : 0 }]}>
          <Icon size={22} color={active ? c.link : c.secondary} strokeWidth={active ? 2.4 : 2.1} />
          {wide && <T style={{ fontWeight: active ? '700' : '500', color: active ? c.link : c.secondary }}>{t(label)}</T>}
        </Tap>;
      })}
    </View>
  </View>;
}

function Current() {
  const screen = useNav(state => state.pages.at(-1)!);
  switch (screen.tab) {
    case 'Home': return <Home />;
    case 'Search': return 'list' in screen && screen.list ? <Collection title={screen.list.title} path={screen.list.path} /> : <Search />;
    case 'Listen': return <Listen listenAt={screen.listenAt} />;
    case 'Library': return <Library shelf={screen.shelf} id={screen.id} />;
    case 'Profile': return <Profile />;
  }
}

function Startup({ failed, retry }: { failed: boolean; retry: () => void }) {
  const { c, t } = useUI();
  return <View style={[s.center, s.flex, { gap: 22, padding: 28, backgroundColor: c.bg }]}>
    <Brand />
    {failed ? <>
      <T style={{ textAlign: 'center', color: c.secondary, maxWidth: 330, lineHeight: 22 }}>{t('Try again in a moment.')}</T>
      <Button label="Retry" icon={RotateCw} onPress={retry} />
    </> : <Busy />}
  </View>;
}

function Shell() {
  const ready = useStore(state => state.ready);
  const { c, dark, layout } = useUI();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);
  const start = useCallback(async () => {
    setFailed(false);
    try { await boot(); return; } catch { await vault.clear().catch(() => undefined); }
    try { await boot(); } catch { setFailed(true); }
  }, []);
  useEffect(() => { void start(); }, [start]);
  useEffect(() => {
    const stop = NetInfo.addEventListener(state => {
      if (state.isConnected === null) return;
      network(state.isConnected && state.isInternetReachable !== false, state.type === 'wifi' || state.type === 'ethernet');
    });
    return stop;
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => foreground(state === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const opened = (url: string | null | undefined) => {
      if (isListenUrl(url)) go({ tab: 'Listen', listenAt: Date.now() });
    };
    void Linking.getInitialURL().then(opened).catch(() => undefined);
    const sub = Linking.addEventListener('url', ({ url }) => opened(url));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (back()) return true;
      if (useNav.getState().pages.at(-1)!.tab === 'Home') return false;
      go({ tab: 'Home' });
      return true;
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (ready || failed) SplashScreen.hideAsync().catch(() => undefined);
  }, [ready, failed]);
  if (!ready) return <Startup failed={failed} retry={() => void start()} />;
  return <View style={[s.flex, { backgroundColor: c.bg, paddingTop: insets.top, paddingBottom: insets.bottom,
    paddingLeft: insets.left, paddingRight: insets.right }]}>
    <StatusBar style={dark ? 'light' : 'dark'} />
    <View style={{ flex: 1, flexDirection: 'row' }}>
      {layout.rail && <Rail />}
      <View style={s.flex}>
        <View style={[s.flex, { alignSelf: 'center', width: '100%', maxWidth: layout.page }]}><Current /></View>
        <MiniPlayer />
        {!layout.rail && <TabBar />}
      </View>
    </View>
    <Sheets />
    <Toast />
  </View>;
}

export default function App() {
  return <SafeAreaProvider>
    <QueryClientProvider client={client}>
      <UIProvider>
        <Shell />
      </UIProvider>
    </QueryClientProvider>
  </SafeAreaProvider>;
}
