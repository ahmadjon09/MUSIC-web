'use client';

import dynamic from 'next/dynamic';

const RootApp = dynamic(() => import('../boot').then((mod) => mod.RootApp), {
  ssr: false,
});

export function ClientEntry() {
  return <RootApp />;
}
