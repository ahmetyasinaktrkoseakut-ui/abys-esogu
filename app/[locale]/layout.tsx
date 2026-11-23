import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "../globals.css";
import {NextIntlClientProvider} from 'next-intl';
import {getMessages} from 'next-intl/server';
import { Providers } from '@/components/Providers';
import { Analytics } from '@vercel/analytics/next';

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://abys.ilahiyat.ogu.edu.tr';

const localeMetadata: Record<string, { title: string; description: string; localeTag: string }> = {
  tr: {
    title: 'ESOGÜ İlahiyat Fakültesi — Akreditasyon Bilgi Yönetim Sistemi (ABYS)',
    description:
      'Eskişehir Osmangazi Üniversitesi İlahiyat Fakültesi Akreditasyon, PUKÖ Döngüsü, Özdeğerlendirme Raporu (ÖDR) ve Ders İzlenceleri Bilgi Yönetim Sistemi.',
    localeTag: 'tr_TR',
  },
  en: {
    title: 'ESOGU Faculty of Theology — Accreditation Management System (ABYS)',
    description:
      'Eskisehir Osmangazi University Faculty of Theology Accreditation, PDCA Cycle, Self-Evaluation Report and Course Syllabi Management System.',
    localeTag: 'en_US',
  },
  ar: {
    title: 'كلية الإلهيات بجامعة إسكي شهير عثمان غازي — نظام إدارة معلومات الاعتماد (ABYS)',
    description:
      'نظام إدارة معلومات الاعتماد والجودة وتقارير التقييم الذاتي والخطط الدراسية لكلية الإلهيات بجامعة إسكي شهير عثمان غازي.',
    localeTag: 'ar_SA',
  },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const meta = localeMetadata[locale] || localeMetadata.tr;
  const googleVerification =
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION ||
    'KTWbLLTpuKtq9G1zlLpfwzBoRMm1b89kjNObdcrH5qM';

  return {
    metadataBase: new URL(siteUrl),
    title: {
      default: meta.title,
      template: `%s | ESOGÜ İlahiyat ABYS`,
    },
    description: meta.description,
    applicationName: 'ESOGÜ İlahiyat ABYS',
    keywords: [
      'ESOGÜ İlahiyat',
      'Akreditasyon Bilgi Yönetim Sistemi',
      'ABYS',
      'Eskişehir Osmangazi Üniversitesi İlahiyat Fakültesi',
      'İAA Akreditasyon',
      'PUKÖ',
      'Ders İzlenceleri',
    ],
    robots: {
      index: true,
      follow: true,
    },
    openGraph: {
      type: 'website',
      siteName: 'ESOGÜ İlahiyat ABYS',
      title: meta.title,
      description: meta.description,
      locale: meta.localeTag,
    },
    ...(googleVerification
      ? {
          verification: {
            google: googleVerification,
          },
        }
      : {}),
  };
}

export default async function RootLayout({
  children,
  params
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{locale: string}>;
}>) {
  const {locale} = await params;
  const messages = await getMessages();
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  return (
    <html
      lang={locale}
      dir={dir}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                if (localStorage.theme === 'dark' || (!('theme' in localStorage) && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                  document.documentElement.classList.add('dark');
                } else {
                  document.documentElement.classList.remove('dark');
                }
              } catch (_) {}
            `,
          }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-slate-50">
        <NextIntlClientProvider messages={messages}>
          <Providers>
            <div className="flex-1 flex flex-col">
              {children}
            </div>
          </Providers>
        </NextIntlClientProvider>
        <Analytics />
      </body>
    </html>
  );
}
