> Historical reference only. For the active Node runtime, see [deployment](./DEPLOY.md).

# Frontend importlari

Yangi npm kutubxonasi qo‘shilmadi. Quyida o‘zgartirilgan fayllarning to‘liq import deklaratsiyalari berilgan. Astro fayllarda importlar frontmatter (`---`) ichida joylashadi.

### `client/astro.config.mjs`

```tsx
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
```

### `client/src/components/MobileTabs.astro`

```tsx
import { mobileTabs, normalisePath } from '../lib/nav';
```

### `client/src/components/Shelf.astro`

```tsx
import TrackCard from './TrackCard.astro';
import type { Track } from '../lib/types';
```

### `client/src/components/SidePanel.tsx`

```tsx
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../islands/Icon';
```

### `client/src/components/Sidebar.tsx`

```tsx
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CommandSearch from '../islands/CommandSearch';
import { Icon } from '../islands/Icon';
import { useLibrary } from '../stores/library';
import { api } from '../lib/api';
import { legalNav, normalisePath, primaryNav } from '../lib/nav';
```

### `client/src/components/TrackCard.astro`

```tsx
import Artwork from './Artwork.astro';
import TrackActions from '../islands/TrackActions';
import { formatCount, formatDuration } from '../lib/format';
import type { Track } from '../lib/types';
```

### `client/src/components/TrackRow.astro`

```tsx
import Artwork from './Artwork.astro';
import TrackActions from '../islands/TrackActions';
import { formatCount, formatDuration } from '../lib/format';
import type { Track } from '../lib/types';
```

### `client/src/islands/CommandSearch.tsx`

```tsx
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { usePlayer } from '../stores/player';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import type { Artist, Track } from '../lib/types';
```

### `client/src/islands/FullPlayer.tsx`

```tsx
import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { LyricsPanel } from './LyricsPanel';
```

### `client/src/islands/LyricsPanel.tsx`

```tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { usePlayer } from '../stores/player';
import { Icon } from './Icon';
import { PanelClose, SidePanel } from '../components/SidePanel';
import type { Lyrics, Track } from '../lib/types';
```

### `client/src/islands/PlayTrack.tsx`

```tsx
import { useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { Icon } from './Icon';
import type { Track } from '../lib/types';
```

### `client/src/islands/PlayerBar.tsx`

```tsx
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../lib/player';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { QueuePanel } from './QueuePanel';
import { LyricsPanel } from './LyricsPanel';
import { FullPlayer } from './FullPlayer';
```

### `client/src/islands/QueuePanel.tsx`

```tsx
import { useMemo, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { PanelClose, SidePanel } from '../components/SidePanel';
```

### `client/src/islands/SearchField.tsx`

```tsx
import { useRef, useState } from 'react';
import { Icon } from './Icon';
```

### `client/src/islands/TrackActions.tsx`

```tsx
import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../stores/player';
import { useLibrary } from '../stores/library';
import { api } from '../lib/api';
import type { Track } from '../lib/types';
import { Icon } from './Icon';
```

### `client/src/layouts/Base.astro`

```tsx
import '../styles/global.css';
import Icons from '../components/Icons.astro';
import Sidebar from '../components/Sidebar';
import PlayerBar from '../islands/PlayerBar';
import MobileTabs from '../components/MobileTabs.astro';
import { API_BASE } from '../lib/api';
```

### `client/src/lib/api.ts`

```tsx
import type {
  Artist,
  ArtistList,
  Genre,
  Health,
  Lyrics,
  Playlist,
  PlaylistList,
  RecognitionResponse,
  Session,
  StreamTicket,
  Track,
  TrackList,
  TrackList as _TrackList,
} from './types';
```

### `client/src/lib/nav.ts`

```tsx
import type { IconName } from '../islands/Icon';
```

### `client/src/lib/player.ts`

```tsx
import { api, absoluteStreamUrl, ApiError } from './api';
import { usePlayer, currentTrack, type PlayerStore } from '../stores/player';
import type { StreamTicket } from './types';
```

### `client/src/pages/charts.astro`

```tsx
import Base from '../layouts/Base.astro';
import PageHeader from '../components/PageHeader.astro';
import TrackRow from '../components/TrackRow.astro';
import Shelf from '../components/Shelf.astro';
import EmptyState from '../components/EmptyState.astro';
import { serverApi } from '../lib/server-api';
import { breadcrumbNode, collectionPageNode } from '../lib/seo';
import { formatCount } from '../lib/format';
```

### `client/src/pages/search.astro`

```tsx
import Base from '../layouts/Base.astro';
import SearchField from '../islands/SearchField';
import TrackRow from '../components/TrackRow.astro';
import EmptyState from '../components/EmptyState.astro';
import { serverApi } from '../lib/server-api';
import { breadcrumbNode } from '../lib/seo';
import { formatCount } from '../lib/format';
import type { Artist, Playlist } from '../lib/types';
```

### `client/src/stores/player.ts`

```tsx
import { create } from 'zustand';
import type { RepeatMode, Track } from '../lib/types';
```
