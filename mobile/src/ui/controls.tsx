import type { ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, Text, TextInput, View,
  type PressableProps, type StyleProp, type TextInputProps, type TextProps, type ViewStyle,
} from 'react-native';
import { ArrowLeft, ChevronRight, Music2, RotateCw, type LucideIcon } from 'lucide-react-native';
import { back } from '../core/navigation';
import { s, useUI } from './theme';

export function T({ style, ...props }: TextProps) {
  const { c } = useUI();
  return <Text maxFontSizeMultiplier={1.7} {...props} style={[{ fontSize: 15, color: c.ink }, style]} />;
}

export function Tap({ style, ...props }: Omit<PressableProps, 'style'> & { style?: StyleProp<ViewStyle> }) {
  return <Pressable accessibilityRole="button" {...props}
    style={({ pressed }) => [style, { opacity: props.disabled ? .46 : pressed ? .65 : 1 }]} />;
}

type Action = { label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean; color?: string };
export function IconButton({ label, icon: Icon, onPress, disabled, color, fill, size = 22, diameter = 48, bg, busy }: Action & {
  fill?: boolean; size?: number; diameter?: number; bg?: string; busy?: boolean;
}) {
  const { c, t } = useUI();
  const ink = color ?? c.ink;
  return <Tap accessibilityLabel={t(label)} onPress={onPress} disabled={disabled}
    style={[s.center, { width: Math.max(diameter, 48), height: Math.max(diameter, 48) }]}>
    <View style={[s.center, { width: diameter, height: diameter, borderRadius: diameter / 2, backgroundColor: bg }]}>
      {busy ? <ActivityIndicator color={ink} /> : <Icon color={ink} size={size} fill={fill ? ink : 'none'} />}
    </View>
  </Tap>;
}

export function Button({ label, icon: Icon, onPress, disabled, tone = 'main', busy, style }: Omit<Action, 'icon'> & {
  icon?: LucideIcon; tone?: 'main' | 'tile' | 'hero' | 'danger'; busy?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const { c, t } = useUI();
  const bg = tone === 'main' ? c.accent : tone === 'hero' ? '#57e4c1' : tone === 'danger' ? c.danger : c.tile;
  const ink = tone === 'main' || tone === 'danger' ? c.on : tone === 'hero' ? '#071511' : c.ink;
  return <Tap accessibilityLabel={t(label)} onPress={onPress} disabled={busy || disabled}
    style={[s.row, s.center, { minHeight: 48, paddingHorizontal: 18, paddingVertical: 8, borderRadius: 28, gap: 8, backgroundColor: bg }, style]}>
    {busy ? <ActivityIndicator color={ink} /> : Icon ? <Icon size={18} color={ink} strokeWidth={2.4} /> : null}
    <T style={{ fontWeight: '700', fontSize: 14, color: ink, flexShrink: 1, textAlign: 'center' }}>{t(label)}</T>
  </Tap>;
}

export function RowButton({ label, icon: Icon, onPress, color, disabled, arrow, extra }: Action & { arrow?: boolean; extra?: string }) {
  const { c, t } = useUI();
  return <Tap onPress={onPress} disabled={disabled} style={[s.row, { gap: 14, minHeight: 54, paddingVertical: 9, paddingHorizontal: 4 }]}>
    <Icon size={21} color={color ?? c.secondary} />
    <T style={[s.strong, s.flex, { color: color ?? c.ink }]}>{t(label)}</T>
    {extra && <T style={[s.caption, { color: c.muted }]}>{extra}</T>}
    {arrow && <ChevronRight size={18} color={c.muted} />}
  </Tap>;
}

export function Field({ label, style, ...props }: TextInputProps & { label: string }) {
  const { c, t } = useUI();
  return <TextInput accessibilityLabel={t(label)} placeholder={t(label)} placeholderTextColor={c.muted}
    selectionColor={c.accent} autoCorrect={false} {...props}
    style={[{ backgroundColor: c.tile, color: c.ink, borderColor: c.line, borderWidth: 1, paddingHorizontal: 16,
      borderRadius: 15, paddingVertical: 13, fontSize: 16, minHeight: 52, outlineWidth: 0 }, style]} />;
}

export function Section({ label, onPress }: { label: string; onPress?: () => void }) {
  const { c, t } = useUI();
  return <View style={[s.between, { gap: 6, minHeight: 48, marginBottom: 6 }]}>
    <T accessibilityRole="header" style={[s.heading, s.flex]}>{t(label)}</T>
    {onPress && <Tap onPress={onPress} style={[s.row, { minHeight: 48, gap: 3 }]}>
      <T style={{ color: c.link, fontSize: 13, fontWeight: '600' }}>{t('See all')}</T>
      <ChevronRight size={15} color={c.link} />
    </Tap>}
  </View>;
}

export function Header({ title, detail, children }: { title: string; detail?: boolean; children?: ReactNode }) {
  const { layout } = useUI();
  return <View style={[s.row, { minHeight: layout.short ? 58 : 77, paddingVertical: 8, gap: 4 }]}>
    {detail && <View style={{ marginLeft: -10 }}><IconButton icon={ArrowLeft} label="Back" onPress={back} /></View>}
    <T numberOfLines={2} accessibilityRole="header" style={[s.title, s.flex, (detail || layout.narrow) && { fontSize: 23 }]}>{title}</T>
    {children}
  </View>;
}

export function Chips<K extends string>({ choices, value, onChange }: { choices: readonly K[]; value: K; onChange: (v: K) => void }) {
  const { c, t } = useUI();
  return <View><ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
    {choices.map(choice => {
      const active = choice === value;
      return <Tap key={choice} onPress={() => onChange(choice)} accessibilityState={{ selected: active }} style={[s.center, { minHeight: 48 }]}>
        <View style={{ backgroundColor: active ? c.accent : c.tile, paddingVertical: 10, paddingHorizontal: 16, borderRadius: 22 }}>
          <T style={{ color: active ? c.on : c.secondary, fontSize: 14, fontWeight: '600' }}>{t(choice)}</T>
        </View>
      </Tap>;
    })}
  </ScrollView></View>;
}

export function Empty({ icon: Icon = Music2, text = 'Nothing here yet', retry, children }: {
  icon?: LucideIcon; text?: string; retry?: () => void; children?: ReactNode;
}) {
  const { c, t } = useUI();
  return <View style={[s.center, { paddingVertical: 38, paddingHorizontal: 16, gap: 15 }]}>
    <Icon size={32} color={c.muted} />
    <T style={{ maxWidth: 338, textAlign: 'center', color: c.secondary, lineHeight: 22 }}>{t(retry ? 'Try again in a moment.' : text)}</T>
    {retry && <Button label="Retry" tone="tile" icon={RotateCw} onPress={retry} />}
    {children}
  </View>;
}

export function Busy() {
  const { c, t } = useUI();
  return <ActivityIndicator style={{ margin: 32 }} color={c.accent} accessibilityLabel={t('Loading')} />;
}
