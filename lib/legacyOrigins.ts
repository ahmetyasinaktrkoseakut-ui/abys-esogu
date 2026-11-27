/**
 * Projeye özel eski uygulama origin listesi.
 * Yalnızca alan adı değişikliği sonrası veritabanında eski tam adresle kalmış
 * /api/storage/<bucket>/<dosya> bağlantılarının mevcut domainin proxy'sine
 * yönlendirilmesi için kullanılır.
 */
export const PROJECT_LEGACY_APP_ORIGINS: readonly string[] = [
  'https://abys-ivory.vercel.app',
];
