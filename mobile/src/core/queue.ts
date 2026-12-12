import type { RepeatMode, Track } from './model';

export function adjacent(
  items: Track[], index: number, direction: 1 | -1, repeat: RepeatMode, automatic: boolean,
  playable: (track: Track) => boolean,
) {
  if (automatic && repeat === 'one' && playable(items[index])) return index;
  for (let step = 1; step <= items.length; step++) {
    const next = index + step * direction;
    if (automatic && repeat !== 'all' && next >= items.length) break;
    const offset = (next + items.length) % items.length;
    if (playable(items[offset])) return offset;
  }
  return -1;
}

export function shuffled(items: Track[], selected: Track) {
  const rest = items.filter(item => item.id !== selected.id);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [selected, ...rest];
}
