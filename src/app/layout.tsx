import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '輕量化跨專業專案協作工具｜內部試用版',
  description: 'PM 派工管理與組員免登入專屬連結進度協作（內部試用版）',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
