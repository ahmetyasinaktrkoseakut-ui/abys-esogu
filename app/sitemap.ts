import type { MetadataRoute } from 'next';

export default function sitemap(): MetadataRoute.Sitemap {
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://abys.ilahiyat.ogu.edu.tr').replace(/\/+$/, '');
  const lastModified = new Date();

  const publicPaths = ['/tr/login', '/tr/izlenceler', '/en/login', '/en/izlenceler'];

  return publicPaths.map((path) => ({
    url: `${siteUrl}${path}`,
    lastModified,
    changeFrequency: path.includes('izlenceler') ? 'weekly' : 'monthly',
    priority: path === '/tr/login' ? 1.0 : 0.8,
  }));
}
