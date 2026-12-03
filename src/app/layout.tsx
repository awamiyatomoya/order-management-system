import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "受注管理システム",
  description: "卸売B2B受注の取り込み、正規化、閲覧を行うMVP",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // テスト環境で起動したとき（scripts/dev-test.mjs）だけ、画面の上に帯を出す。本番では設定しない。
  const environmentLabel = process.env.NEXT_PUBLIC_APP_ENV_LABEL?.trim();

  return (
    <html lang="ja" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body className="min-h-full flex flex-col">
        {environmentLabel ? (
          <div className="sticky top-0 z-50 bg-amber-400 px-4 py-1 text-center text-sm font-semibold text-amber-950">
            {environmentLabel}（本番のデータではありません）
          </div>
        ) : null}
        {children}
      </body>
    </html>
  );
}
