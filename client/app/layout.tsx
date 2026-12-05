import type { Viewport } from 'next';
import '../src/styles/index.css';
import { buildApiOrigin } from '../src/next/seoMeta';

const THEME_INIT_SCRIPT = `(function () {
  try {
    var stored = localStorage.getItem('auralis.theme');
    var choice = stored === 'light' || stored === 'dark' ? stored : 'system';
    var dark = matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = choice === 'system' ? (dark ? 'dark' : 'light') : choice;
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    if (choice !== 'system') {
      var color = theme === 'dark' ? '#12110f' : '#faf7f2';
      document.querySelectorAll('meta[name="theme-color"]').forEach(function (meta) {
        meta.setAttribute('content', color);
        meta.removeAttribute('media');
      });
    }
  } catch (error) {}
})();`;

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  colorScheme: 'dark light',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#12110f' },
    { media: '(prefers-color-scheme: light)', color: '#faf7f2' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const apiOrigin = buildApiOrigin();
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Auralis" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="format-detection" content="telephone=no" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="sitemap" type="application/xml" title="Sitemap" href="/sitemap.xml" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="/favicon.ico" sizes="48x48" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        {apiOrigin ? (
          <>
            <link rel="preconnect" href={apiOrigin} crossOrigin="" />
            <link rel="dns-prefetch" href={apiOrigin} />
          </>
        ) : null}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <div id="root">{children}</div>
        <noscript>Auralis needs JavaScript enabled to play music.</noscript>
      </body>
    </html>
  );
}
