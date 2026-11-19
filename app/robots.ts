import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://abys.ilahiyat.ogu.edu.tr').replace(/\/+$/, '');

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/tr/login', '/tr/izlenceler', '/en/login', '/en/izlenceler', '/ar/login', '/ar/izlenceler'],
        disallow: ['/api/', '/_next/', '/tr/olcutler/', '/tr/atamalar/', '/tr/veri-onayi/', '/tr/ayarlar/'],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
