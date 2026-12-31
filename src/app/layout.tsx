import type { Metadata } from 'next';
import { MobileViewportSync } from '@/components/MobileViewportSync';
import './globals.css';

export const metadata: Metadata = {
  title: '輕量化跨專業專案協作工具',
  description: '我的專案、獨立專案規劃、方向 D 專案主頁與甘特圖協作',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Noto+Sans+TC:wght@400;500;600;700&display=swap"
        />
      </head>
      <body>
        <MobileViewportSync />
        {children}
      </body>
    </html>
  );
}
