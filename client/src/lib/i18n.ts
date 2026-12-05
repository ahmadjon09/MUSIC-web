import { create } from 'zustand';
import en from '../locales/en.json';
import ru from '../locales/ru.json';
import uz from '../locales/uz.json';

export type Language = 'en' | 'ru' | 'uz';
interface LocaleState {
  language: Language;
  interests: string[];
  setLanguage: (language: Language) => void;
  setInterests: (interests: string[]) => void;
}
const KEY = 'auralis.locale.v1';
function read(): { language: Language; interests: string[] } {
  try {
    if (typeof localStorage === 'undefined') return { language: 'en', interests: [] };
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { language: ['uz', 'ru', 'en'].includes(value.language) ? value.language : 'en', interests: Array.isArray(value.interests) ? value.interests.filter((v: unknown) => typeof v === 'string') : [] };
  } catch { return { language: 'en', interests: [] }; }
}
const save = (state: LocaleState) => { try { localStorage.setItem(KEY, JSON.stringify({ language: state.language, interests: state.interests })); } catch { /* Private browsing. */ } };
export const useLocale = create<LocaleState>((set, get) => ({
  ...read(),
  setLanguage: (language) => { set({ language }); document.documentElement.lang = language; save(get()); },
  setInterests: (interests) => { set({ interests }); save(get()); },
}));
export function t(message: string, values: Record<string, string | number | null | undefined> = {}): string {
  const language = useLocale.getState().language;
  const catalog: Record<string, string> = language === 'ru' ? ru : language === 'uz' ? uz : en;
  const text = catalog[message] ?? message;
  return text.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole));
}
export const localeTag = () => ({ en: 'en-US', ru: 'ru-RU', uz: 'uz-UZ' })[useLocale.getState().language];
