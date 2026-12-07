import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const MIGRATION_20261201_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261201_evidence_rename_atomic.sql'
);
const MIGRATION_20261203_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261203_odr_puko_evidence_attach_atomic.sql'
);
const MIGRATION_20261207_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261207_odr_puko_reset_status_on_content_change.sql'
);

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || '';
const TEST_DATABASE_NAME = process.env.TEST_DATABASE_NAME || '';
const TEST_DATABASE_DROP_CONFIRMATION = process.env.TEST_DATABASE_DROP_CONFIRMATION || '';
const REQUIRED_DROP_CONFIRMATION = 'DROP_ONLY_DISPOSABLE_EVIDENCE_RENAME_TEST_DB';

function assertSafeIsolatedDatabaseUrl(rawUrl, expectedDatabaseName, dropConfirmation) {
  if (!rawUrl) {
    throw new Error(
      'TEST_DATABASE_URL tanımlı değil. Bu test yalnızca izole yerel PostgreSQL (localhost/127.0.0.1) üzerinde çalıştırılmalıdır.'
    );
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Geçersiz TEST_DATABASE_URL biçimi.');
  }
  const host = (parsed.hostname || '').toLowerCase();
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!allowedHosts.has(host) || host.includes('supabase')) {
    throw new Error(
      `Güvenlik engeli: Canlı veya uzak veritabanına bağlantı yasaktır (host=${host}).`
    );
  }

  const urlDatabaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (
    !expectedDatabaseName ||
    !/^evidence_rename_scratch_[a-z0-9_]{6,}$/.test(expectedDatabaseName) ||
    urlDatabaseName !== expectedDatabaseName
  ) {
    throw new Error(
      'Güvenlik engeli: TEST_DATABASE_NAME açıkça belirtilmeli, URL içindeki adla eşleşmeli ve evidence_rename_scratch_<ek> biçiminde olmalıdır.'
    );
  }
  if (dropConfirmation !== REQUIRED_DROP_CONFIRMATION) {
    throw new Error(
      `Güvenlik engeli: TEST_DATABASE_DROP_CONFIRMATION=${REQUIRED_DROP_CONFIRMATION} gereklidir.`
    );
  }
}

function assertConnectedDatabaseIdentity(actualDatabaseName, expectedDatabaseName) {
  if (
    actualDatabaseName !== expectedDatabaseName ||
    !/^evidence_rename_scratch_[a-z0-9_]{6,}$/.test(actualDatabaseName)
  ) {
    throw new Error(
      `Güvenlik engeli: Bağlanılan veritabanı (${actualDatabaseName}) beklenen geçici test DB (${expectedDatabaseName}) değil.`
    );
  }
}

// Guard self-checks
assert.throws(
  () => assertSafeIsolatedDatabaseUrl('postgres://localhost/postgres', 'postgres', REQUIRED_DROP_CONFIRMATION),
  /evidence_rename_scratch_/
);
assert.throws(
  () =>
    assertSafeIsolatedDatabaseUrl(
      'postgres://localhost/evidence_rename_scratch_example123',
      'evidence_rename_scratch_example123',
      ''
    ),
  /TEST_DATABASE_DROP_CONFIRMATION/
);

async function setupRepresentativeSchema(client) {
  await client.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END
    $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY
    );

    DROP TRIGGER IF EXISTS trg_puko_sync_evidence_names ON public.puko_degerlendirmeleri;
    DROP TRIGGER IF EXISTS trg_odr_sync_evidence_names ON public.ozdegerlendirme_raporlari;
    DROP TABLE IF EXISTS public.system_islem_loglari CASCADE;
    DROP TABLE IF EXISTS public.dosya_yetkilendirmeleri CASCADE;
    DROP TABLE IF EXISTS public.ozdegerlendirme_raporlari CASCADE;
    DROP TABLE IF EXISTS public.puko_degerlendirmeleri CASCADE;
    DROP TABLE IF EXISTS public.donemler CASCADE;
    DROP TABLE IF EXISTS public.alt_olcutler CASCADE;

    CREATE TABLE public.alt_olcutler (
      id INTEGER PRIMARY KEY,
      kod TEXT NOT NULL,
      olcut_adi TEXT
    );

    CREATE TABLE public.donemler (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      donem_adi TEXT NOT NULL,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT timezone('utc', now()),
      is_sealed BOOLEAN DEFAULT false
    );

    CREATE TABLE public.puko_degerlendirmeleri (
      id SERIAL PRIMARY KEY,
      alt_olcut_id INTEGER NOT NULL REFERENCES public.alt_olcutler(id),
      birim_id INTEGER,
      puko_asamasi VARCHAR NOT NULL,
      olgunluk_seviyesi INTEGER,
      aciklama TEXT,
      kanit_dosya_url TEXT,
      olusturulma_tarihi TIMESTAMP WITHOUT TIME ZONE DEFAULT now(),
      durum VARCHAR DEFAULT 'Beklemede',
      red_nedeni TEXT,
      user_id UUID REFERENCES auth.users(id),
      kanit_dosyalari JSONB DEFAULT '[]'::jsonb,
      olgunluk_puani INTEGER DEFAULT 0,
      anket_verisi JSONB,
      baslangic_tarihi DATE,
      bitis_tarihi DATE,
      ust_birim_onerileri JSONB,
      donem_id UUID NOT NULL REFERENCES public.donemler(id),
      risk_analizi TEXT,
      CONSTRAINT puko_degerlendirmeleri_unique_olcut_asamasi_donem UNIQUE (alt_olcut_id, puko_asamasi, donem_id)
    );

    CREATE TABLE public.ozdegerlendirme_raporlari (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      alt_olcut_id TEXT NOT NULL,
      donem_id TEXT NOT NULL,
      icerik TEXT,
      kanitlar JSONB DEFAULT '[]'::jsonb,
      olusturulma_tarihi TIMESTAMPTZ DEFAULT timezone('utc', now()),
      onay_durumu TEXT DEFAULT 'bekliyor',
      red_nedeni TEXT,
      yonetici_anket_analizi TEXT,
      birim_anket_degerlendirmesi TEXT,
      icerik_en TEXT
    );

    CREATE TABLE public.dosya_yetkilendirmeleri (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      alt_olcut_id INTEGER REFERENCES public.alt_olcutler(id) ON DELETE RESTRICT,
      puko_degerlendirme_id INTEGER REFERENCES public.puko_degerlendirmeleri(id) ON DELETE SET NULL,
      ozdegerlendirme_raporu_id UUID REFERENCES public.ozdegerlendirme_raporlari(id) ON DELETE SET NULL,
      donem_id UUID REFERENCES public.donemler(id) ON DELETE SET NULL,
      owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      original_url TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      CONSTRAINT uq_dosya_yetki_bucket_path UNIQUE (bucket, storage_path)
    );

    CREATE TABLE public.system_islem_loglari (
      id BIGSERIAL PRIMARY KEY,
      user_id UUID,
      kullanici_id UUID,
      islem_tipi TEXT,
      tablo_adi TEXT,
      kayit_id TEXT,
      eski_veri JSONB,
      yeni_veri JSONB,
      detay TEXT,
      tarih TIMESTAMPTZ DEFAULT now()
    );
  `);
}

async function runTests() {
  assertSafeIsolatedDatabaseUrl(
    TEST_DATABASE_URL,
    TEST_DATABASE_NAME,
    TEST_DATABASE_DROP_CONFIRMATION
  );

  const sql20261201 = fs.readFileSync(MIGRATION_20261201_PATH, 'utf8');
  const sql20261203 = fs.readFileSync(MIGRATION_20261203_PATH, 'utf8');
  const sql20261207 = fs.readFileSync(MIGRATION_20261207_PATH, 'utf8');

  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();

  try {
    const idRes = await client.query('SELECT current_database() AS database_name, version()');
    assertConnectedDatabaseIdentity(idRes.rows[0].database_name, TEST_DATABASE_NAME);
    console.log('Connected to isolated PostgreSQL:', idRes.rows[0].version);

    await setupRepresentativeSchema(client);
    await client.query(sql20261201);
    await client.query(sql20261203);
    await client.query(sql20261207);
    // Re-run all three for idempotency
    await client.query(sql20261201);
    await client.query(sql20261203);
    await client.query(sql20261207);
    console.log('PASS [1] Representative schema + 20261201 + 20261203 + 20261207 migrations ran cleanly (idempotent).');

    const donemActiveId = '11111111-1111-4111-8111-111111111111';
    const donemSealedId = '22222222-2222-4222-8222-222222222222';
    const donemInactiveId = '33333333-3333-4333-8333-333333333333';
    const userId = '44444444-4444-4444-8444-444444444444';

    await client.query('INSERT INTO auth.users (id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
    await client.query(
      `INSERT INTO public.alt_olcutler (id, kod, olcut_adi) VALUES (34, 'B.5.2', 'Sosyal Faaliyetler'), (35, 'B.5.3', 'Tesisler')`
    );
    await client.query(
      `INSERT INTO public.donemler (id, donem_adi, is_active, is_sealed) VALUES
       ($1, '2026', true, false),
       ($2, '2025-Sealed', false, true),
       ($3, '2024-Inactive', false, false)`,
      [donemActiveId, donemSealedId, donemInactiveId]
    );

    // 2. Concurrent attach_odr_evidence_to_puko when target PUKÖ row does not exist yet
    const client2 = new Client({ connectionString: TEST_DATABASE_URL });
    await client2.connect();
    try {
      const [r1, r2] = await Promise.all([
        client.query(
          `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean) AS res`,
          [
            donemActiveId,
            34,
            'uygulama',
            'dokumanlar',
            '34_uygulama_1001_aaaaaaaaaaaa.pdf',
            '/api/storage/dokumanlar/34_uygulama_1001_aaaaaaaaaaaa.pdf',
            'Ilk Kanit.pdf',
            'Ilk Kanit.pdf',
            120,
            122880,
            'application/pdf',
            'ev-attach-1',
            userId,
            false,
          ]
        ),
        client2.query(
          `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean) AS res`,
          [
            donemActiveId,
            34,
            'uygulama',
            'dokumanlar',
            '34_uygulama_1002_bbbbbbbbbbbb.pdf',
            '/api/storage/dokumanlar/34_uygulama_1002_bbbbbbbbbbbb.pdf',
            'Ikinci Kanit.pdf',
            'Ikinci Kanit.pdf',
            240,
            245760,
            'application/pdf',
            'ev-attach-2',
            userId,
            false,
          ]
        ),
      ]);

      assert.equal(r1.rows[0].res.odr_persisted, false);
      assert.equal(r2.rows[0].res.odr_persisted, false);

      const odrCountAfterMissing = Number(
        (await client.query('SELECT count(*) FROM public.ozdegerlendirme_raporlari')).rows[0].count
      );
      assert.equal(odrCountAfterMissing, 0, 'Must NOT force-create empty ÖDR row');

      const pukoAfterConcurrent = (
        await client.query(
          `SELECT id, durum, kanit_dosyalari FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
          [donemActiveId]
        )
      ).rows[0];
      assert.equal(pukoAfterConcurrent.durum, 'Taslak');
      assert.equal(pukoAfterConcurrent.kanit_dosyalari.length, 2, 'Both concurrent uploads must survive ON CONFLICT');

      const mapCount = Number(
        (await client.query('SELECT count(*) FROM public.dosya_yetkilendirmeleri')).rows[0].count
      );
      assert.equal(mapCount, 2);
      console.log('PASS [2] Concurrent new PUKÖ attach (ON CONFLICT) preserved both uploads & did not create empty ÖDR.');
    } finally {
      await client2.end();
    }

    // 3. Idempotent repeat call + E_PERIOD_SEALED + E_PERIOD_INACTIVE + E_PUKO_LOCKED rollback
    const idempRes = await client.query(
      `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean) AS res`,
      [
        donemActiveId,
        34,
        'uygulama',
        'dokumanlar',
        '34_uygulama_1001_aaaaaaaaaaaa.pdf',
        '/api/storage/dokumanlar/34_uygulama_1001_aaaaaaaaaaaa.pdf',
        'Ilk Kanit.pdf',
        'Ilk Kanit.pdf',
        120,
        122880,
        'application/pdf',
        'ev-attach-1',
        userId,
        false,
      ]
    );
    assert.equal(idempRes.rows[0].res.puko_kanitlar.length, 2, 'Idempotent repeat must not duplicate');

    await assert.rejects(
      () =>
        client.query(
          `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean)`,
          [
            donemSealedId,
            34,
            'planlama',
            'dokumanlar',
            '34_planlama_999_cccccccccccc.pdf',
            '/api/storage/dokumanlar/34_planlama_999_cccccccccccc.pdf',
            'Sealed.pdf',
            'Sealed.pdf',
            10,
            1024,
            'application/pdf',
            'ev-sealed',
            userId,
            true,
          ]
        ),
      /E_PERIOD_SEALED/
    );

    await assert.rejects(
      () =>
        client.query(
          `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean)`,
          [
            donemInactiveId,
            34,
            'planlama',
            'dokumanlar',
            '34_planlama_998_dddddddddddd.pdf',
            '/api/storage/dokumanlar/34_planlama_998_dddddddddddd.pdf',
            'Inactive.pdf',
            'Inactive.pdf',
            10,
            1024,
            'application/pdf',
            'ev-inactive',
            userId,
            false,
          ]
        ),
      /E_PERIOD_INACTIVE/
    );

    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET is_locked = true WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
      [donemActiveId]
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean)`,
          [
            donemActiveId,
            34,
            'uygulama',
            'dokumanlar',
            '34_uygulama_997_eeeeeeeeeeee.pdf',
            '/api/storage/dokumanlar/34_uygulama_997_eeeeeeeeeeee.pdf',
            'Locked.pdf',
            'Locked.pdf',
            10,
            1024,
            'application/pdf',
            'ev-locked',
            userId,
            false,
          ]
        ),
      /E_PUKO_LOCKED/
    );
    const afterLockFailMapCount = Number(
      (await client.query('SELECT count(*) FROM public.dosya_yetkilendirmeleri')).rows[0].count
    );
    assert.equal(afterLockFailMapCount, 2, 'Rollback must prevent orphan mapping row');
    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET is_locked = false WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
      [donemActiveId]
    );
    console.log('PASS [3] Idempotency + E_PERIOD_SEALED / E_PERIOD_INACTIVE / E_PUKO_LOCKED atomic rollback verified.');

    // 4. When ÖDR exists, attach_odr_evidence_to_puko updates ONLY kanitlar & preserves icerik/icerik_en/onay_durumu/red_nedeni
    const odrId = '55555555-5555-4555-8555-555555555555';
    await client.query(
      `INSERT INTO public.ozdegerlendirme_raporlari (id, alt_olcut_id, donem_id, icerik, icerik_en, kanitlar, onay_durumu, red_nedeni)
       VALUES ($1, '34', $2, '<p>TR Cumle</p>', '<p>EN Sentence</p>', $3::jsonb, 'onaylandi', NULL)`,
      [
        odrId,
        donemActiveId,
        JSON.stringify([
          {
            name: 'Ilk Kanit.pdf',
            url: '/api/storage/dokumanlar/34_uygulama_1001_aaaaaaaaaaaa.pdf',
            evidence_id: 'ev-attach-1',
            no: 1,
          },
          {
            name: 'Ikinci Kanit.pdf',
            url: '/api/storage/dokumanlar/34_uygulama_1002_bbbbbbbbbbbb.pdf',
            evidence_id: 'ev-attach-2',
            no: 2,
          },
        ]),
      ]
    );

    const attachWithOdr = await client.query(
      `SELECT public.attach_odr_evidence_to_puko($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::integer, $10::bigint, $11::text, $12::text, $13::uuid, $14::boolean) AS res`,
      [
        donemActiveId,
        34,
        'uygulama',
        'dokumanlar',
        '34_uygulama_1003_ffffffffffff.pdf',
        '/api/storage/dokumanlar/34_uygulama_1003_ffffffffffff.pdf',
        'Ucuncu Kanit.pdf',
        'Ucuncu Kanit.pdf',
        55,
        56320,
        'application/pdf',
        'ev-attach-3',
        userId,
        false,
      ]
    );
    assert.equal(attachWithOdr.rows[0].res.odr_persisted, true);
    assert.equal(attachWithOdr.rows[0].res.odr_evidence_no, 3);

    const odrCheck = (
      await client.query('SELECT icerik, icerik_en, onay_durumu, red_nedeni, kanitlar FROM public.ozdegerlendirme_raporlari WHERE id = $1', [odrId])
    ).rows[0];
    assert.equal(odrCheck.icerik, '<p>TR Cumle</p>');
    assert.equal(odrCheck.icerik_en, '<p>EN Sentence</p>');
    assert.equal(odrCheck.onay_durumu, 'onaylandi');
    assert.equal(odrCheck.kanitlar.length, 3);
    console.log('PASS [4] Attach with existing ÖDR updated only kanitlar & preserved icerik/icerik_en/onay_durumu.');

    // 5. 3-way merge tests: save_odr_with_evidence_merge & save_puko_with_evidence_merge
    // Client loaded with base [ev-attach-1, ev-attach-2] (before ev-attach-3 was attached!)
    // Client explicitly deleted ev-attach-1, kept ev-attach-2, and added an external link!
    const odrMergeRes = await client.query(
      `SELECT public.save_odr_with_evidence_merge($1::uuid, $2::integer, $3::jsonb, $4::jsonb, $5::text, $6::text, $7::text, NULL, NULL, false, false, false) AS res`,
      [
        donemActiveId,
        34,
        JSON.stringify([
          {
            name: 'Ikinci Kanit.pdf',
            url: '/api/storage/dokumanlar/34_uygulama_1002_bbbbbbbbbbbb.pdf',
            evidence_id: 'ev-attach-2',
            no: 1,
          },
          {
            name: 'Dis Baglanti',
            url: 'https://ilahiyat.ogu.edu.tr/duyuru#top',
            no: 2,
          },
        ]),
        JSON.stringify(['id:ev-attach-1', 'id:ev-attach-2']),
        'evidence_only',
        '<p>BU EZILMEMELI</p>',
        '<p>SHOULD NOT OVERWRITE</p>',
      ]
    );
    const mergedOdr = odrMergeRes.rows[0].res.data;
    assert.equal(mergedOdr.icerik, '<p>TR Cumle</p>', 'evidence_only must preserve icerik');
    assert.equal(mergedOdr.icerik_en, '<p>EN Sentence</p>', 'evidence_only must preserve icerik_en');
    assert.equal(mergedOdr.onay_durumu, 'onaylandi', 'evidence_only must preserve onay_durumu');
    assert.deepEqual(
      mergedOdr.kanitlar.map(k => k.name),
      ['Ikinci Kanit.pdf', 'Ucuncu Kanit.pdf', 'Dis Baglanti'],
      'Explicit deletion of ev-attach-1 applied AND concurrent ev-attach-3 preserved AND external URL added'
    );

    // Full save with REAL content change resets onay_durumu = 'bekliyor' & red_nedeni = NULL + same-scope PUKÖ rows to 'Beklemede'
    await client.query(
      `UPDATE public.ozdegerlendirme_raporlari SET red_nedeni = 'Eski red nedeni' WHERE id = $1`,
      [odrId]
    );
    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET durum = 'Onaylandı', red_nedeni = 'Eski puko nedeni' WHERE alt_olcut_id = 34 AND donem_id = $1`,
      [donemActiveId]
    );
    const odrFullRes = await client.query(
      `SELECT public.save_odr_with_evidence_merge($1::uuid, $2::integer, $3::jsonb, $4::jsonb, $5::text, $6::text, $7::text, NULL, NULL, false, false, false) AS res`,
      [
        donemActiveId,
        34,
        JSON.stringify(mergedOdr.kanitlar),
        JSON.stringify([
          'id:ev-attach-2',
          'id:ev-attach-3',
          'url:https://ilahiyat.ogu.edu.tr/duyuru',
        ]),
        'full',
        '<p>Guncel TR Metin</p>',
        '<p>Updated EN Text</p>',
      ]
    );
    assert.equal(odrFullRes.rows[0].res.content_changed, true);
    assert.equal(odrFullRes.rows[0].res.data.icerik, '<p>Guncel TR Metin</p>');
    assert.equal(odrFullRes.rows[0].res.data.onay_durumu, 'bekliyor', 'full save with real content change must reset onay_durumu to bekliyor');
    assert.equal(odrFullRes.rows[0].res.data.red_nedeni, null, 'full save with real content change must clear red_nedeni');
    const pukoAfterOdrEdit = (
      await client.query(
        `SELECT durum, red_nedeni FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
        [donemActiveId]
      )
    ).rows[0];
    assert.equal(pukoAfterOdrEdit.durum, 'Beklemede');
    assert.equal(pukoAfterOdrEdit.red_nedeni, null);

    // Stale/missing base_evidence_identities must raise E_EVIDENCE_CONFLICT and NOT write
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.save_odr_with_evidence_merge($1::uuid, $2::integer, $3::jsonb, $4::jsonb, $5::text, $6::text, $7::text, NULL, NULL, false, false, false)`,
          [
            donemActiveId,
            34,
            JSON.stringify([{ name: 'X', url: '/api/storage/dokumanlar/34_uygulama_1001_aaaaaaaaaaaa.pdf' }]),
            null,
            'full',
            '<p>OVERWRITE ATTEMPT</p>',
            '<p>OVERWRITE</p>',
          ]
        ),
      /E_EVIDENCE_CONFLICT/
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.save_odr_with_evidence_merge($1::uuid, $2::integer, $3::jsonb, $4::jsonb, $5::text, $6::text, $7::text, NULL, NULL, false, false, false)`,
          [
            donemActiveId,
            34,
            JSON.stringify([{ name: 'Kimliksiz Oge' }]),
            JSON.stringify([]),
            'full',
            '<p>OVERWRITE</p>',
            '<p>OVERWRITE</p>',
          ]
        ),
      /E_EVIDENCE_CONFLICT/
    );

    // Empty base with existing DB evidence must conflict and preserve the entire ODR row.
    const odrBeforeEmptyBase = (
      await client.query("SELECT icerik, icerik_en, onay_durumu, red_nedeni, kanitlar FROM public.ozdegerlendirme_raporlari WHERE id = $1", [odrId])
    ).rows[0];
    await assert.rejects(
      () =>
        client.query(
          "SELECT public.save_odr_with_evidence_merge($1::uuid, $2::integer, $3::jsonb, $4::jsonb, $5::text, $6::text, $7::text, NULL, NULL, false, false, false)",
          [
            donemActiveId,
            34,
            JSON.stringify([]),
            JSON.stringify([]),
            'full',
            '<p>EMPTY BASE OVERWRITE</p>',
            '<p>EMPTY BASE OVERWRITE</p>',
          ]
        ),
      /E_EVIDENCE_CONFLICT/
    );
    const odrAfterEmptyBase = (
      await client.query("SELECT icerik, icerik_en, onay_durumu, red_nedeni, kanitlar FROM public.ozdegerlendirme_raporlari WHERE id = $1", [odrId])
    ).rows[0];
    assert.deepEqual(odrAfterEmptyBase, odrBeforeEmptyBase, 'ODR empty-base conflict must not write any fields');
    console.log('PASS [5a] ODR non-empty DB evidence + empty base returned conflict without changing row.');
    // PUKÖ save_puko_with_evidence_merge: stale client preserves ev-attach-3 while deleting ev-attach-1; real content change resets durum to Beklemede
    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET durum = 'Onaylandı', red_nedeni = 'Eski neden' WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
      [donemActiveId]
    );
    const pukoMergeRes = await client.query(
      `SELECT public.save_puko_with_evidence_merge($1::uuid, $2::integer, $3::text, $4::jsonb, $5::jsonb, $6::text, $7::text, NULL, false, NULL, false, $8::uuid, false) AS res`,
      [
        donemActiveId,
        34,
        'uygulama',
        JSON.stringify([
          {
            name: 'Ikinci Kanit.pdf',
            url: '/api/storage/dokumanlar/34_uygulama_1002_bbbbbbbbbbbb.pdf',
            evidence_id: 'ev-attach-2',
            evidence_no: 2,
          },
        ]),
        JSON.stringify(['id:ev-attach-1', 'id:ev-attach-2']),
        'full',
        '<p>Yeni PUKO aciklamasi</p>',
        userId,
      ]
    );
    const mergedPuko = pukoMergeRes.rows[0].res.data;
    assert.equal(pukoMergeRes.rows[0].res.content_changed, true);
    assert.equal(mergedPuko.aciklama, '<p>Yeni PUKO aciklamasi</p>');
    assert.equal(mergedPuko.durum, 'Beklemede', 'PUKÖ full save with real content change must reset durum to Beklemede');
    assert.equal(mergedPuko.red_nedeni, null, 'PUKÖ full save with real content change must clear red_nedeni');
    assert.deepEqual(
      mergedPuko.kanit_dosyalari.map(k => k.name),
      ['Ikinci Kanit.pdf', 'Ucuncu Kanit.pdf'],
      'PUKÖ 3-way merge deleted ev-attach-1 and kept concurrent ev-attach-3'
    );

    // Empty base with existing DB evidence must conflict and preserve the entire PUKÖ row.
    const pukoBeforeEmptyBase = (
      await client.query("SELECT aciklama, durum, red_nedeni, kanit_dosyalari FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'", [donemActiveId])
    ).rows[0];
    await assert.rejects(
      () =>
        client.query(
          "SELECT public.save_puko_with_evidence_merge($1::uuid, $2::integer, $3::text, $4::jsonb, $5::jsonb, $6::text, $7::text, NULL, false, NULL, false, $8::uuid, false)",
          [
            donemActiveId,
            34,
            'uygulama',
            JSON.stringify([]),
            JSON.stringify([]),
            'full',
            '<p>EMPTY BASE OVERWRITE</p>',
            userId,
          ]
        ),
      /E_EVIDENCE_CONFLICT/
    );
    const pukoAfterEmptyBase = (
      await client.query("SELECT aciklama, durum, red_nedeni, kanit_dosyalari FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'", [donemActiveId])
    ).rows[0];
    assert.deepEqual(pukoAfterEmptyBase, pukoBeforeEmptyBase, 'PUKÖ empty-base conflict must not write any fields');
    console.log('PASS [5b] PUKÖ non-empty DB evidence + empty base returned conflict without changing row.');
    // PUKÖ evidence_only mode preserves aciklama and durum
    const pukoEvOnly = await client.query(
      `SELECT public.save_puko_with_evidence_merge($1::uuid, $2::integer, $3::text, $4::jsonb, $5::jsonb, $6::text, $7::text, NULL, false, NULL, false, $8::uuid, false) AS res`,
      [
        donemActiveId,
        34,
        'uygulama',
        JSON.stringify(mergedPuko.kanit_dosyalari),
        JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3']),
        'evidence_only',
        '<p>EZILMEMELI</p>',
        userId,
      ]
    );
    assert.equal(pukoEvOnly.rows[0].res.data.aciklama, '<p>Yeni PUKO aciklamasi</p>');
    console.log('PASS [5] 3-way merge (ÖDR + PUKÖ), evidence_only/full modes, status preservation & 409 conflicts verified.');

    // 6. Verify function privileges (including new set_odr_and_puko_approval_status)
    const privRes = await client.query(`
      SELECT
        has_function_privilege('anon', 'public.attach_odr_evidence_to_puko(uuid,integer,text,text,text,text,text,text,integer,bigint,text,text,uuid,boolean)', 'EXECUTE') AS anon_attach,
        has_function_privilege('authenticated', 'public.attach_odr_evidence_to_puko(uuid,integer,text,text,text,text,text,text,integer,bigint,text,text,uuid,boolean)', 'EXECUTE') AS auth_attach,
        has_function_privilege('service_role', 'public.attach_odr_evidence_to_puko(uuid,integer,text,text,text,text,text,text,integer,bigint,text,text,uuid,boolean)', 'EXECUTE') AS svc_attach,
        has_function_privilege('anon', 'public.save_odr_with_evidence_merge(uuid,integer,jsonb,jsonb,text,text,text,text,text,boolean,boolean,boolean)', 'EXECUTE') AS anon_odr,
        has_function_privilege('service_role', 'public.save_odr_with_evidence_merge(uuid,integer,jsonb,jsonb,text,text,text,text,text,boolean,boolean,boolean)', 'EXECUTE') AS svc_odr,
        has_function_privilege('authenticated', 'public.save_puko_with_evidence_merge(uuid,integer,text,jsonb,jsonb,text,text,text,boolean,jsonb,boolean,uuid,boolean)', 'EXECUTE') AS auth_puko,
        has_function_privilege('service_role', 'public.save_puko_with_evidence_merge(uuid,integer,text,jsonb,jsonb,text,text,text,boolean,jsonb,boolean,uuid,boolean)', 'EXECUTE') AS svc_puko,
        has_function_privilege('anon', 'public.set_odr_and_puko_approval_status(uuid,integer,text,uuid,text)', 'EXECUTE') AS anon_app,
        has_function_privilege('authenticated', 'public.set_odr_and_puko_approval_status(uuid,integer,text,uuid,text)', 'EXECUTE') AS auth_app,
        has_function_privilege('service_role', 'public.set_odr_and_puko_approval_status(uuid,integer,text,uuid,text)', 'EXECUTE') AS svc_app
    `);
    assert.equal(privRes.rows[0].anon_attach, false);
    assert.equal(privRes.rows[0].auth_attach, false);
    assert.equal(privRes.rows[0].svc_attach, true);
    assert.equal(privRes.rows[0].anon_odr, false);
    assert.equal(privRes.rows[0].svc_odr, true);
    assert.equal(privRes.rows[0].auth_puko, false);
    assert.equal(privRes.rows[0].svc_puko, true);
    assert.equal(privRes.rows[0].anon_app, false);
    assert.equal(privRes.rows[0].auth_app, false);
    assert.equal(privRes.rows[0].svc_app, true);
    console.log('PASS [6] Function EXECUTE privileges verified (service_role only).');

    // 7. Comprehensive 20261207 acceptance tests:
    //    - Rejected & Approved ÖDR content reset + scope isolation (all stages of criterion+period only)
    //    - Unchanged full / evidence_only / new INSERT preservation
    //    - Partial concurrent survey / risk updates preserving concurrent text
    //    - PUKÖ ON CONFLICT fallback concurrent test (2 pg clients)
    //    - Bidirectional concurrent collision: approve/reject vs content edit (2 pg clients)
    //    - Atomic approval RPC: scope mismatch, period guards, duplicates, partial-drift resync

    // Seed out-of-scope records (criterion 35 same period + criterion 34 inactive period)
    const odrOtherCritId = '66666666-6666-4666-8666-666666666666';
    const odrOtherPeriodId = '77777777-7777-4777-8777-777777777777';
    await client.query(
      `INSERT INTO public.puko_degerlendirmeleri (alt_olcut_id, donem_id, puko_asamasi, aciklama, durum, red_nedeni)
       VALUES
         (34, $1, 'planlama', 'Planlama aciklama', 'Onaylandı', NULL),
         (34, $1, 'kontrol', 'Kontrol aciklama', 'Reddedildi', 'Kontrol reddi'),
         (35, $1, 'uygulama', 'Baska olcut', 'Onaylandı', NULL),
         (34, $2, 'uygulama', 'Pasif donem', 'Onaylandı', NULL)
       ON CONFLICT (alt_olcut_id, puko_asamasi, donem_id) DO UPDATE SET durum = EXCLUDED.durum, red_nedeni = EXCLUDED.red_nedeni`,
      [donemActiveId, donemInactiveId]
    );
    await client.query(
      `INSERT INTO public.ozdegerlendirme_raporlari (id, alt_olcut_id, donem_id, icerik, icerik_en, onay_durumu, red_nedeni)
       VALUES
         ($1, '35', $3, '<p>Baska olcut</p>', '<p>Other</p>', 'onaylandi', NULL),
         ($2, '34', $4, '<p>Pasif donem</p>', '<p>Inactive</p>', 'onaylandi', NULL)`,
      [odrOtherCritId, odrOtherPeriodId, donemActiveId, donemInactiveId]
    );

    // 7a. New PUKÖ insert -> 'Taslak'; New ÖDR insert -> 'bekliyor' without touching existing PUKÖ rows
    const newPukoRes = await client.query(
      `SELECT public.save_puko_with_evidence_merge($1::uuid, 35, 'planlama', '[]'::jsonb, '[]'::jsonb, 'full', '<p>Yeni planlama</p>', NULL, false, NULL, false, $2::uuid, false) AS res`,
      [donemActiveId, userId]
    );
    assert.equal(newPukoRes.rows[0].res.created, true);
    assert.equal(newPukoRes.rows[0].res.data.durum, 'Taslak');

    await client.query(`DELETE FROM public.ozdegerlendirme_raporlari WHERE alt_olcut_id = '35' AND donem_id = $1`, [donemActiveId]);
    const newOdrCrit35 = await client.query(
      `SELECT public.save_odr_with_evidence_merge($1::uuid, 35, '[]'::jsonb, '[]'::jsonb, 'full', '<p>Ilk 35 ODR</p>', '<p>First 35 EN</p>', NULL, NULL, false, false, false) AS res`,
      [donemActiveId]
    );
    assert.equal(newOdrCrit35.rows[0].res.created, true);
    assert.equal(newOdrCrit35.rows[0].res.data.onay_durumu, 'bekliyor');
    const puko35AfterNewOdr = (
      await client.query(
        `SELECT durum FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 35 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
        [donemActiveId]
      )
    ).rows[0];
    assert.equal(puko35AfterNewOdr.durum, 'Onaylandı', 'Brand-new ÖDR INSERT must not reset existing PUKÖ');
    await client.query(
      `UPDATE public.ozdegerlendirme_raporlari SET id = $1, onay_durumu = 'onaylandi' WHERE alt_olcut_id = '35' AND donem_id = $2`,
      [odrOtherCritId, donemActiveId]
    );

    // Also test rejected PUKÖ real content change -> Beklemede + red_nedeni NULL, and evidence_only preserving rejected PUKÖ/ÖDR
    const rejPukoEdit = await client.query(
      `SELECT public.save_puko_with_evidence_merge($1::uuid, 34, 'kontrol', '[]'::jsonb, '[]'::jsonb, 'full', 'Kontrol guncel aciklama', NULL, false, NULL, false, $2::uuid, false) AS res`,
      [donemActiveId, userId]
    );
    assert.equal(rejPukoEdit.rows[0].res.data.durum, 'Beklemede');
    assert.equal(rejPukoEdit.rows[0].res.data.red_nedeni, null);

    // 7b. Rejected ÖDR real content change resets ÖDR & ALL existing PUKÖ stages of criterion 34 (active period)
    await client.query(
      `UPDATE public.ozdegerlendirme_raporlari SET onay_durumu = 'reddedildi', red_nedeni = 'Duzeltme gerekli' WHERE id = $1`,
      [odrId]
    );
    const rejectEditRes = await client.query(
      `SELECT public.save_odr_with_evidence_merge($1::uuid, 34, $2::jsonb, $3::jsonb, 'full', '<p>Duzeltilmis TR</p>', '<p>Updated EN Text</p>', NULL, NULL, false, false, false) AS res`,
      [
        donemActiveId,
        JSON.stringify(mergedOdr.kanitlar),
        JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3', 'url:https://ilahiyat.ogu.edu.tr/duyuru']),
      ]
    );
    assert.equal(rejectEditRes.rows[0].res.data.onay_durumu, 'bekliyor');
    assert.equal(rejectEditRes.rows[0].res.data.red_nedeni, null);
    const crit34StagesAfterOdr = (
      await client.query(
        `SELECT puko_asamasi, durum, red_nedeni FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $1 ORDER BY puko_asamasi`,
        [donemActiveId]
      )
    ).rows;
    assert.equal(crit34StagesAfterOdr.length, 3);
    for (const st of crit34StagesAfterOdr) {
      assert.equal(st.durum, 'Beklemede', `Stage ${st.puko_asamasi} must reset to Beklemede`);
      assert.equal(st.red_nedeni, null);
    }

    // Verify out-of-scope records were NOT touched
    const outOfScopeCheck = await client.query(
      `SELECT
        (SELECT onay_durumu FROM public.ozdegerlendirme_raporlari WHERE id = $1) AS odr35,
        (SELECT onay_durumu FROM public.ozdegerlendirme_raporlari WHERE id = $2) AS odr_inactive,
        (SELECT durum FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 35 AND donem_id = $3 AND puko_asamasi = 'uygulama') AS puko35,
        (SELECT durum FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $4 AND puko_asamasi = 'uygulama') AS puko_inactive`,
      [odrOtherCritId, odrOtherPeriodId, donemActiveId, donemInactiveId]
    );
    assert.equal(outOfScopeCheck.rows[0].odr35, 'onaylandi');
    assert.equal(outOfScopeCheck.rows[0].odr_inactive, 'onaylandi');
    assert.equal(outOfScopeCheck.rows[0].puko35, 'Onaylandı');
    assert.equal(outOfScopeCheck.rows[0].puko_inactive, 'Onaylandı');

    // 7c. Unchanged 'full' ÖDR & PUKÖ preserve existing status/red_nedeni
    await client.query(
      `UPDATE public.ozdegerlendirme_raporlari SET onay_durumu = 'onaylandi', red_nedeni = NULL WHERE id = $1`,
      [odrId]
    );
    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET durum = 'Onaylandı', red_nedeni = NULL WHERE alt_olcut_id = 34 AND donem_id = $1`,
      [donemActiveId]
    );
    const unchangedOdrFull = await client.query(
      `SELECT public.save_odr_with_evidence_merge($1::uuid, 34, $2::jsonb, $3::jsonb, 'full', '<p>Duzeltilmis TR</p>', '<p>Updated EN Text</p>', NULL, NULL, false, false, false) AS res`,
      [
        donemActiveId,
        JSON.stringify(mergedOdr.kanitlar),
        JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3', 'url:https://ilahiyat.ogu.edu.tr/duyuru']),
      ]
    );
    assert.equal(unchangedOdrFull.rows[0].res.content_changed, false);
    assert.equal(unchangedOdrFull.rows[0].res.data.onay_durumu, 'onaylandi');

    const unchangedPukoFull = await client.query(
      `SELECT public.save_puko_with_evidence_merge($1::uuid, 34, 'uygulama', $2::jsonb, $3::jsonb, 'full', '<p>Yeni PUKO aciklamasi</p>', NULL, false, NULL, false, $4::uuid, false) AS res`,
      [
        donemActiveId,
        JSON.stringify(mergedPuko.kanit_dosyalari),
        JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3']),
        userId,
      ]
    );
    assert.equal(unchangedPukoFull.rows[0].res.content_changed, false);
    assert.equal(unchangedPukoFull.rows[0].res.data.durum, 'Onaylandı');

    // 7d. Partial concurrent survey update preserves DB icerik & partial PUKÖ risk update preserves DB aciklama
    const partialOdrRes = await client.query(
      `SELECT public.save_odr_with_evidence_merge($1::uuid, 34, $2::jsonb, $3::jsonb, 'full', NULL, NULL, 'Birim Anket Degerlendirmesi v1', NULL, true, false, false) AS res`,
      [
        donemActiveId,
        JSON.stringify(mergedOdr.kanitlar),
        JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3', 'url:https://ilahiyat.ogu.edu.tr/duyuru']),
      ]
    );
    assert.equal(partialOdrRes.rows[0].res.data.icerik, '<p>Duzeltilmis TR</p>', 'NULL p_icerik must preserve live DB icerik');
    assert.equal(partialOdrRes.rows[0].res.data.birim_anket_degerlendirmesi, 'Birim Anket Degerlendirmesi v1');
    assert.equal(partialOdrRes.rows[0].res.data.onay_durumu, 'bekliyor');

    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET durum = 'Onaylandı', red_nedeni = NULL WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'uygulama'`,
      [donemActiveId]
    );
    const partialPukoRes = await client.query(
      `SELECT public.save_puko_with_evidence_merge($1::uuid, 34, 'uygulama', $2::jsonb, $3::jsonb, 'full', NULL, 'Guncel risk notu', true, NULL, false, $4::uuid, false) AS res`,
      [
        donemActiveId,
        JSON.stringify(mergedPuko.kanit_dosyalari),
        JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3']),
        userId,
      ]
    );
    assert.equal(partialPukoRes.rows[0].res.data.aciklama, '<p>Yeni PUKO aciklamasi</p>', 'NULL p_aciklama must preserve live DB aciklama');
    assert.equal(partialPukoRes.rows[0].res.data.risk_analizi, 'Guncel risk notu');
    assert.equal(partialPukoRes.rows[0].res.data.durum, 'Beklemede');

    // 7e. Atomic approval RPC checks: scope mismatch, missing report, period guards, duplicate & partial drift resync
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.set_odr_and_puko_approval_status($1::uuid, 35, 'approve', $2::uuid, NULL)`,
          [donemActiveId, odrId]
        ),
      /E_ODR_SCOPE_MISMATCH/
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', '99999999-9999-4999-8999-999999999999'::uuid, NULL)`,
          [donemActiveId]
        ),
      /E_ODR_NOT_FOUND/
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.set_odr_and_puko_approval_status('88888888-8888-4888-8888-888888888888'::uuid, 34, 'approve', NULL, NULL)`
        ),
      /E_PERIOD_NOT_FOUND/
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', NULL, NULL)`,
          [donemInactiveId]
        ),
      /E_PERIOD_INACTIVE/
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', NULL, NULL)`,
          [donemSealedId]
        ),
      /E_PERIOD_SEALED/
    );

    const app1 = (
      await client.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', $2::uuid, NULL) AS res`,
        [donemActiveId, odrId]
      )
    ).rows[0].res;
    assert.equal(app1.duplicate, false);
    assert.equal(app1.odr.onay_durumu, 'onaylandi');
    assert.equal(app1.updated_puko_count, 3);

    const appDup = (
      await client.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', $2::uuid, NULL) AS res`,
        [donemActiveId, odrId]
      )
    ).rows[0].res;
    assert.equal(appDup.duplicate, true);
    assert.equal(appDup.updated_puko_count, 0);

    // Partial drift on one PUKÖ stage must NOT be treated as duplicate
    await client.query(
      `UPDATE public.puko_degerlendirmeleri SET durum = 'Beklemede' WHERE alt_olcut_id = 34 AND donem_id = $1 AND puko_asamasi = 'kontrol'`,
      [donemActiveId]
    );
    const appResync = (
      await client.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', $2::uuid, NULL) AS res`,
        [donemActiveId, odrId]
      )
    ).rows[0].res;
    assert.equal(appResync.duplicate, false, 'Partial drift in PUKÖ must resync, not duplicate');

    const rej1 = (
      await client.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'reject', $2::uuid, 'Eksik tablo verisi') AS res`,
        [donemActiveId, odrId]
      )
    ).rows[0].res;
    assert.equal(rej1.duplicate, false);
    assert.equal(rej1.odr.onay_durumu, 'reddedildi');
    assert.equal(rej1.odr.red_nedeni, 'Eksik tablo verisi');

    const rejDup = (
      await client.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'reject', $2::uuid, 'Eksik tablo verisi') AS res`,
        [donemActiveId, odrId]
      )
    ).rows[0].res;
    assert.equal(rejDup.duplicate, true);
    assert.equal(rejDup.updated_puko_count, 0);

    // 7f. Concurrent 2-client tests: ON CONFLICT fallback in PUKÖ + bidirectional approve/reject vs content edit
    const clientA = new Client({ connectionString: TEST_DATABASE_URL });
    const clientB = new Client({ connectionString: TEST_DATABASE_URL });
    await clientA.connect();
    await clientB.connect();
    try {
      // ON CONFLICT fallback branch on new stage 'onlem' for criterion 35
      await clientA.query('BEGIN');
      await clientA.query(
        `INSERT INTO public.puko_degerlendirmeleri (alt_olcut_id, donem_id, puko_asamasi, aciklama, durum, red_nedeni)
         VALUES (35, $1, 'onlem', '<p>Ilk insert</p>', 'Reddedildi', 'Eski ret')`,
        [donemActiveId]
      );
      const bFallbackPromise = clientB.query(
        `SELECT public.save_puko_with_evidence_merge($1::uuid, 35, 'onlem', '[]'::jsonb, '[]'::jsonb, 'full', '<p>Farkli B metni</p>', NULL, false, NULL, false, $2::uuid, false) AS res`,
        [donemActiveId, userId]
      );
      await new Promise((r) => setTimeout(r, 150));
      await clientA.query('COMMIT');
      const bFallbackRes = (await bFallbackPromise).rows[0].res;
      assert.equal(bFallbackRes.created, false, 'Must hit ON CONFLICT fallback branch');
      assert.equal(bFallbackRes.content_changed, true);
      assert.equal(bFallbackRes.data.durum, 'Beklemede');
      assert.equal(bFallbackRes.data.red_nedeni, null);

      // ON CONFLICT fallback with identical content preserves existing durum/red_nedeni
      await clientA.query('BEGIN');
      await clientA.query(
        `INSERT INTO public.puko_degerlendirmeleri (alt_olcut_id, donem_id, puko_asamasi, aciklama, durum, red_nedeni)
         VALUES (35, $1, 'olgunluk', '<p>Ayni metin</p>', 'Onaylandı', NULL)`,
        [donemActiveId]
      );
      const bFallbackSamePromise = clientB.query(
        `SELECT public.save_puko_with_evidence_merge($1::uuid, 35, 'olgunluk', '[]'::jsonb, '[]'::jsonb, 'full', '<p>Ayni metin</p>', NULL, false, NULL, false, $2::uuid, false) AS res`,
        [donemActiveId, userId]
      );
      await new Promise((r) => setTimeout(r, 150));
      await clientA.query('COMMIT');
      const bFallbackSameRes = (await bFallbackSamePromise).rows[0].res;
      assert.equal(bFallbackSameRes.created, false);
      assert.equal(bFallbackSameRes.content_changed, false);
      assert.equal(bFallbackSameRes.data.durum, 'Onaylandı');

      // Bidirectional collision Direction 1: Approve holds canonical locks, content edit waits -> final BOTH bekliyor + Beklemede
      await clientA.query('BEGIN');
      await clientA.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', $2::uuid, NULL) AS res`,
        [donemActiveId, odrId]
      );
      const bEditWaitPromise = clientB.query(
        `SELECT public.save_odr_with_evidence_merge($1::uuid, 34, $2::jsonb, $3::jsonb, 'full', '<p>Yarisan edit 1</p>', '<p>Updated EN Text</p>', NULL, NULL, false, false, false) AS res`,
        [
          donemActiveId,
          JSON.stringify(mergedOdr.kanitlar),
          JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3', 'url:https://ilahiyat.ogu.edu.tr/duyuru']),
        ]
      );
      await new Promise((r) => setTimeout(r, 150));
      await clientA.query('COMMIT');
      await bEditWaitPromise;

      const afterDir1 = await client.query(
        `SELECT
          (SELECT onay_durumu FROM public.ozdegerlendirme_raporlari WHERE id = $1) AS odr_status,
          (SELECT count(*) FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $2 AND durum <> 'Beklemede') AS non_pending_puko`,
        [odrId, donemActiveId]
      );
      assert.equal(afterDir1.rows[0].odr_status, 'bekliyor');
      assert.equal(Number(afterDir1.rows[0].non_pending_puko), 0, 'Zero split-brain after approve -> edit collision');

      // Bidirectional collision Direction 2: Content edit holds locks, reject waits -> final BOTH reddedildi + Reddedildi
      await clientA.query('BEGIN');
      await clientA.query(
        `SELECT public.save_odr_with_evidence_merge($1::uuid, 34, $2::jsonb, $3::jsonb, 'full', '<p>Yarisan edit 2</p>', '<p>Updated EN Text</p>', NULL, NULL, false, false, false) AS res`,
        [
          donemActiveId,
          JSON.stringify(mergedOdr.kanitlar),
          JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3', 'url:https://ilahiyat.ogu.edu.tr/duyuru']),
        ]
      );
      const bRejectWaitPromise = clientB.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'reject', $2::uuid, 'Cakisma sonrasi ret') AS res`,
        [donemActiveId, odrId]
      );
      await new Promise((r) => setTimeout(r, 150));
      await clientA.query('COMMIT');
      await bRejectWaitPromise;

      const afterDir2 = await client.query(
        `SELECT
          (SELECT onay_durumu FROM public.ozdegerlendirme_raporlari WHERE id = $1) AS odr_status,
          (SELECT count(*) FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $2 AND durum <> 'Reddedildi') AS non_rejected_puko`,
        [odrId, donemActiveId]
      );
      assert.equal(afterDir2.rows[0].odr_status, 'reddedildi');
      assert.equal(Number(afterDir2.rows[0].non_rejected_puko), 0, 'Zero split-brain after edit -> reject collision');

      // Bidirectional collision Direction 2b: Content edit holds locks, approve waits -> final BOTH onaylandi + Onaylandı
      await clientA.query('BEGIN');
      await clientA.query(
        `SELECT public.save_odr_with_evidence_merge($1::uuid, 34, $2::jsonb, $3::jsonb, 'full', '<p>Yarisan edit 3</p>', '<p>Updated EN Text</p>', NULL, NULL, false, false, false) AS res`,
        [
          donemActiveId,
          JSON.stringify(mergedOdr.kanitlar),
          JSON.stringify(['id:ev-attach-2', 'id:ev-attach-3', 'url:https://ilahiyat.ogu.edu.tr/duyuru']),
        ]
      );
      const bApproveWaitPromise = clientB.query(
        `SELECT public.set_odr_and_puko_approval_status($1::uuid, 34, 'approve', $2::uuid, NULL) AS res`,
        [donemActiveId, odrId]
      );
      await new Promise((r) => setTimeout(r, 150));
      await clientA.query('COMMIT');
      await bApproveWaitPromise;

      const afterDir2b = await client.query(
        `SELECT
          (SELECT onay_durumu FROM public.ozdegerlendirme_raporlari WHERE id = $1) AS odr_status,
          (SELECT count(*) FROM public.puko_degerlendirmeleri WHERE alt_olcut_id = 34 AND donem_id = $2 AND durum <> 'Onaylandı') AS non_approved_puko`,
        [odrId, donemActiveId]
      );
      assert.equal(afterDir2b.rows[0].odr_status, 'onaylandi');
      assert.equal(Number(afterDir2b.rows[0].non_approved_puko), 0, 'Zero split-brain after edit -> approve collision');
    } finally {
      await clientA.end();
      await clientB.end();
    }

    console.log('PASS [7] 20261207 status reset, partial stale guards, ON CONFLICT fallback, atomic approval RPC & bidirectional collision tests verified.');

    console.log('\nALL ISOLATED POSTGRESQL 20261203 MIGRATION & MERGE RPC TESTS PASSED!');
  } finally {
    await client.end();
  }
}

runTests().catch(err => {
  console.error('POSTGRESQL 20261203 TEST FAILED:', err);
  process.exit(1);
});
