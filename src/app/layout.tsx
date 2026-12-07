import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Technical POC｜輕量化跨專業專案協作工具',
  description: 'Technical POC verification site (fictional test data only)',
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
