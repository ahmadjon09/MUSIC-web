import { useState } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import {
  Check, Copyright, Eye, EyeOff, FileText, LogOut, Pencil, RefreshCw, ShieldCheck, Trash2, UserRound,
} from 'lucide-react-native';
import { cleanDisplayName, isEmail, isValidDisplayName, MAX_DISPLAY_NAME, MAX_PASSWORD, MIN_PASSWORD } from '../../../client/src/lib/account';
import { ApiError, SITE } from '../core/api';
import { type Settings } from '../core/model';
import { back, closeSheets, open, replaceSheet, type Form } from '../core/navigation';
import { deleteAccount, notify, refresh, rename, settings, signIn, signOut, useStore } from '../core/store';
import { Avatar } from '../ui/Artwork';
import { Button, Field, Header, IconButton, RowButton, Section, T, Tap } from '../ui/controls';
import { s, useUI } from '../ui/theme';

function legal(path: 'privacy' | 'terms' | 'dmca') {
  void Linking.openURL(`${SITE}/${path}`).catch(() => notify('Try again in a moment.'));
}
function form(form: Form) { open({ kind: 'account', form }); }

function Preference<K extends keyof Settings>({ field, label, values }: { field: K; label: string; values: [Settings[K], string][] }) {
  const selected = useStore(state => state.settings[field]);
  const { c, t } = useUI();
  return <View style={{ gap: 10 }}>
    <T style={s.strong}>{t(label)}</T>
    <View style={[s.row, { backgroundColor: c.tile, padding: 4, borderRadius: 18, flexWrap: 'wrap', gap: 2 }]}>
      {values.map(([id, name]) => {
        const active = id === selected;
        return <Tap key={id} accessibilityRole="radio" accessibilityState={{ selected: active }} accessibilityLabel={t(name)}
          onPress={() => settings({ [field]: id })}
          style={[s.center, { flexGrow: 1, flexBasis: 72, paddingHorizontal: 4, paddingVertical: 5, minHeight: 48, borderRadius: 14,
            backgroundColor: active ? c.soft : undefined }]}>
          <T style={{ fontSize: 14, color: active ? c.link : c.secondary, fontWeight: active ? '700' : '500', textAlign: 'center' }}>{t(name)}</T>
        </Tap>;
      })}
    </View>
  </View>;
}

export function Profile() {
  const { c, t, layout: { pad, content, narrow } } = useUI();
  const user = useStore(state => state.auth?.user);
  const online = useStore(state => state.online);
  const sync = useStore(state => state.sync);
  const wide = content >= 820;
  const description = <T style={{ color: c.secondary, lineHeight: 21, fontSize: 14 }}>
    {t('Sync your likes, playlists and listening history with the website. Downloads stay on this device.')}
  </T>;
  return <ScrollView style={s.page} contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: 28 }}>
    <Header title={t('Profile')} />
    <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 40 : 12 }}>
      <View style={{ flex: wide ? 1 : undefined }}>
        <View style={{ backgroundColor: c.panel, borderWidth: 1, borderColor: c.line, padding: narrow ? 14 : 20, borderRadius: 22, gap: 17 }}>
          <View style={[s.row, { gap: 14 }]}>
            <Avatar size={58} />
            {user ? <View style={[s.flex, { gap: 5 }]}>
              <T style={s.heading} numberOfLines={2}>{user.display_name}</T>
              <T style={[s.caption, { color: c.secondary }]} numberOfLines={1}>{user.email}</T>
            </View> : <T style={[s.heading, s.flex]}>{t('Your music on every device')}</T>}
          </View>
          {description}
          {user ? <View>
            <RowButton label={!online || sync === 'waiting' ? 'Saved on this device' : sync === 'syncing' ? 'Syncing…' : 'Sync now'}
              icon={RefreshCw} onPress={() => void refresh()} color={c.link} disabled={!online || sync === 'syncing'} />
            <RowButton label="Edit profile" icon={Pencil} onPress={() => form('Edit profile')} />
            <RowButton label="Sign out" icon={LogOut} onPress={() => form('Sign out')} />
          </View> : <View style={{ flexDirection: narrow ? 'column' : 'row', flexWrap: 'wrap', gap: 10 }}>
            <Button style={{ flexGrow: 1 }} onPress={() => form('Sign in')} label="Sign in" />
            <Button style={{ flexGrow: 1 }} onPress={() => form('Create account')} tone="tile" label="Create account" />
          </View>}
        </View>
      </View>
      <View style={{ flex: wide ? 1 : undefined }}>
        <Section label="Settings" />
        <View style={{ gap: 20, marginBottom: 24 }}>
          <Preference field="language" label="Language" values={[["uz", "O‘zbek"], ["ru", "Русский"], ["en", "English"]]} />
          <Preference field="theme" label="Theme" values={[["dark", "Dark"], ["light", "Light"], ["system", "System"]]} />
          <Preference field="quality" label="Audio quality" values={[["auto", "Auto"], ["low", "96 kb/s"], ["high", "192 kb/s"]]} />
        </View>
        <View style={{ borderTopColor: c.line, borderTopWidth: 1, paddingTop: 10 }}>
          <RowButton icon={ShieldCheck} label="Privacy Policy" arrow onPress={() => legal('privacy')} />
          <RowButton icon={FileText} label="Terms of Service" arrow onPress={() => legal('terms')} />
          <RowButton icon={Copyright} label="Copyright" arrow onPress={() => legal('dmca')} />
          {user && <RowButton icon={Trash2} label="Delete account" color={c.danger} onPress={() => form('Delete account')} />}
        </View>
      </View>
    </View>
  </ScrollView>;
}

function failure(e: unknown) {
  if (e instanceof ApiError) {
    if (e.code === 'invalid_credentials') return 'Check your password or email.';
    if (e.code === 'email_taken') return 'Email already in use.';
    if (e.code === 'account_banned') return 'Account unavailable.';
  }
  return 'Try again in a moment.';
}
export function AccountForm({ action }: { action: Form }) {
  const { c, t } = useUI();
  const user = useStore(state => state.auth?.user);
  const online = useStore(s => s.online);
  const [name, setName] = useState(user?.display_name ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const register = action === 'Create account';
  const enter = action === 'Sign in' || register;
  const edit = action === 'Edit profile';
  const erase = action === 'Delete account';
  const exit = action === 'Sign out';
  const submit = async () => {
    if (!online && !exit) return setError('You are offline');
    if (enter && (!isEmail(email) || !password)) return setError('Enter a valid email and password.');
    if (register && password.length < MIN_PASSWORD) return setError('Password must be at least 8 characters.');
    setBusy(true);
    try {
      if (exit) await signOut();
      else if (erase) await deleteAccount(password);
      else if (edit) await rename(cleanDisplayName(name));
      else await signIn(email, password, register ? { name: cleanDisplayName(name), consent: accepted } : undefined);
      closeSheets();
    } catch (e) { setError(failure(e)); }
    finally { setBusy(false); }
  };
  return <View style={{ gap: 14 }}>
    {exit && <T style={{ color: c.secondary, lineHeight: 22 }}>{t('Your saved music will be available when you sign back in.')}</T>}
    {erase && <T style={{ color: c.secondary, lineHeight: 22 }}>{t('Deletion removes your account, library and downloads from this device. This cannot be undone. Enter your password to confirm.')}</T>}
    {(edit || register) && <Field label="Display name" value={name} onChangeText={setName} autoComplete="name" maxLength={MAX_DISPLAY_NAME} />}
    {enter && <Field label="Email" value={email} onChangeText={setEmail} autoComplete="email" keyboardType="email-address" autoCapitalize="none" maxLength={254} />}
    {!edit && !exit && <View>
      <Field label="Password" style={{ paddingRight: 54 }} secureTextEntry={!visible} maxLength={MAX_PASSWORD} value={password} onChangeText={setPassword}
        autoComplete={register ? 'new-password' : 'current-password'} autoCapitalize="none" />
      <View style={{ position: 'absolute', right: 4, top: 2 }}>
        <IconButton size={20} color={c.secondary} icon={visible ? EyeOff : Eye} label={visible ? 'Hide password' : 'Show password'} onPress={() => setVisible(v => !v)} />
      </View>
    </View>}
    {register && <>
      <View style={[s.row, { flexWrap: 'wrap', columnGap: 18 }]}>
        {(['terms', 'privacy'] as const).map(path => <Tap key={path} accessibilityRole="link" onPress={() => legal(path)} style={[s.center, { minHeight: 48 }]}>
          <T style={[s.strong, { color: c.link }]}>{t(path === 'terms' ? 'Terms' : 'Privacy')}</T>
        </Tap>)}
      </View>
      <Tap accessibilityRole="checkbox" accessibilityState={{ checked: accepted }} onPress={() => setAccepted(v => !v)} style={[s.row, { minHeight: 48, gap: 12 }]}>
        <View style={[s.center, { width: 24, height: 24, borderRadius: 6, borderColor: accepted ? c.accent : c.muted, borderWidth: 1.5,
          backgroundColor: accepted ? c.accent : undefined }]}>{accepted && <Check size={18} color={c.on} />}</View>
        <T style={[s.flex, { lineHeight: 20 }]}>{t('I accept the Terms and Privacy Policy.')}</T>
      </Tap>
    </>}
    {!!error && <T accessibilityRole="alert" style={{ color: c.danger }}>{t(error)}</T>}
    <Button label={action} icon={erase ? Trash2 : enter ? UserRound : undefined} onPress={() => void submit()} busy={busy}
      disabled={(register && !accepted) || ((edit || register) && !isValidDisplayName(name)) || (erase && !password)} tone={erase ? 'danger' : 'main'} />
    {enter ? <Button tone="tile" label={register ? 'Sign in' : 'Create account'} disabled={busy}
      onPress={() => replaceSheet({ kind: 'account', form: register ? 'Sign in' : 'Create account' })} /> : <Button label="Cancel" tone="tile" onPress={back} />}
  </View>;
}
