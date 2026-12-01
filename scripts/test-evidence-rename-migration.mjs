import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261201_evidence_rename_atomic.sql'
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
      `Güvenlik engeli: Canlı veya uzak veritabanına bağlantı yasaktır (host=${host}). Yalnızca localhost/127.0.0.1 kullanın.`
    );
  }

  const urlDatabaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (
    !expectedDatabaseName ||
    !/^evidence_rename_scratch_[a-z0-9_]{6,}$/.test(expectedDatabaseName) ||
    urlDatabaseName !== expectedDatabaseName
  ) {
    throw new Error(
      'Güvenlik engeli: TEST_DATABASE_NAME açıkça belirtilmeli, URL içindeki veritabanı adıyla eşleşmeli ve evidence_rename_scratch_<benzersiz-ek> biçiminde olmalıdır.'
    );
  }
  if (dropConfirmation !== REQUIRED_DROP_CONFIRMATION) {
    throw new Error(
      `Güvenlik engeli: Yıkıcı test kurulumu için TEST_DATABASE_DROP_CONFIRMATION=${REQUIRED_DROP_CONFIRMATION} açıkça verilmelidir.`
    );
  }
}

function assertConnectedDatabaseIdentity(actualDatabaseName, expectedDatabaseName) {
  if (
    actualDatabaseName !== expectedDatabaseName ||
    !/^evidence_rename_scratch_[a-z0-9_]{6,}$/.test(actualDatabaseName)
  ) {
    throw new Error(
      `Güvenlik engeli: Bağlanılan veritabanı (${actualDatabaseName}) açıkça belirtilen geçici test veritabanı (${expectedDatabaseName}) değil. Hiçbir DDL çalıştırılmadı.`
    );
  }
}

// Guard self-checks: localhost alone must never authorize destructive setup.
assert.throws(
  () => assertSafeIsolatedDatabaseUrl('postgres://localhost/postgres', 'postgres', REQUIRED_DROP_CONFIRMATION),
  /evidence_rename_scratch_/
);
assert.throws(
  () => assertSafeIsolatedDatabaseUrl(
    'postgres://localhost/evidence_rename_scratch_example123',
    'evidence_rename_scratch_example123',
    ''
  ),
  /TEST_DATABASE_DROP_CONFIRMATION/
);
assert.throws(
  () => assertConnectedDatabaseIdentity('postgres', 'evidence_rename_scratch_example123'),
  /Hiçbir DDL çalıştırılmadı/
);

async function setupIsolatedSchema(client) {
  // Minimal fixture roles matching Supabase grants in migration
  await client.query(`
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
  `);

  await client.query(`
    DROP TRIGGER IF EXISTS trg_puko_sync_evidence_names ON public.puko_degerlendirmeleri;
    DROP TRIGGER IF EXISTS trg_odr_sync_evidence_names ON public.ozdegerlendirme_raporlari;
    DROP TABLE IF EXISTS public.system_islem_loglari CASCADE;
    DROP TABLE IF EXISTS public.dosya_yetkilendirmeleri CASCADE;
    DROP TABLE IF EXISTS public.ozdegerlendirme_raporlari CASCADE;
    DROP TABLE IF EXISTS public.puko_degerlendirmeleri CASCADE;
  `);

  // Mirror ESOGÜ table column types (intentionally omit is_locked on puko_degerlendirmeleri
  // to verify ALTER TABLE ... ADD COLUMN IF NOT EXISTS is_locked works cleanly)
  await client.query(`
    CREATE TABLE public.puko_degerlendirmeleri (
      id SERIAL PRIMARY KEY,
      alt_olcut_id INTEGER NOT NULL,
      donem_id UUID NOT NULL,
      puko_asamasi TEXT NOT NULL,
      kanit_dosyalari JSONB DEFAULT '[]'::jsonb
    );

    CREATE TABLE public.ozdegerlendirme_raporlari (
      id UUID PRIMARY KEY,
      alt_olcut_id TEXT NOT NULL,
      donem_id TEXT NOT NULL,
      kanitlar JSONB DEFAULT '[]'::jsonb
    );

    CREATE TABLE public.dosya_yetkilendirmeleri (
      id UUID PRIMARY KEY,
      bucket TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      resource_type TEXT NOT NULL DEFAULT 'puko',
      resource_id TEXT,
      alt_olcut_id INTEGER,
      puko_degerlendirme_id INTEGER,
      ozdegerlendirme_raporu_id UUID,
      donem_id UUID,
      owner_id UUID,
      original_url TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      CONSTRAINT uq_dosya_yetki_bucket_path UNIQUE (bucket, storage_path)
    );

    CREATE TABLE public.system_islem_loglari (
      id BIGSERIAL PRIMARY KEY,
      user_id UUID,
      islem_tipi TEXT,
      tablo_adi TEXT,
      kayit_id TEXT,
      eski_veri JSONB,
      yeni_veri JSONB,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
}

async function runTests() {
  assertSafeIsolatedDatabaseUrl(
    TEST_DATABASE_URL,
    TEST_DATABASE_NAME,
    TEST_DATABASE_DROP_CONFIRMATION
  );
  const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();

  try {
    const identityRes = await client.query('SELECT current_database() AS database_name, version()');
    assertConnectedDatabaseIdentity(identityRes.rows[0].database_name, TEST_DATABASE_NAME);
    const versionRes = { rows: [{ version: identityRes.rows[0].version }] };
    console.log('Connected to isolated PostgreSQL:', versionRes.rows[0].version);

    // 1. Setup fixture schema and execute migration verbatim (twice for idempotency)
    await setupIsolatedSchema(client);
    await client.query(migrationSql);
    await client.query(migrationSql);
    console.log('PASS [1] Migration executed cleanly (and idempotently on second run).');

    const colCheck = await client.query(`
      SELECT column_name, data_type, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'puko_degerlendirmeleri'
        AND column_name = 'is_locked'
    `);
    assert.equal(colCheck.rows.length, 1, 'is_locked column must be added by migration');

    // 2. Verify PostgreSQL LIKE backslash trap vs explicit POSITION(chr(92) IN ...)
    const likeBugProof = await client.query(`
      SELECT
        (E'a\\\\b' LIKE '%\\%') AS broken_like_result,
        (POSITION(pg_catalog.chr(92) IN E'a\\\\b') > 0) AS position_chr92_result
    `);
    assert.equal(likeBugProof.rows[0].broken_like_result, false);
    assert.equal(likeBugProof.rows[0].position_chr92_result, true);
    console.log('PASS [2] Confirmed PG LIKE escape behavior vs POSITION(chr(92) IN ...).');

    // 3. Test extract_evidence_storage_key: valid paths accepted
    const validCases = [
      {
        label: 'relative proxy URL',
        item: { url: '/api/storage/kanit_dosyalari/u1/rapor_planlama_1.pdf' },
        expected: { bucket: 'kanit_dosyalari', storage_path: 'u1/rapor_planlama_1.pdf' },
      },
      {
        label: 'allowed host proxy URL + UTF-8 + query/hash',
        item: {
          url: 'https://abys.ilahiyat.ogu.edu.tr/api/storage/dokumanlar/2026/ek%201%20%C3%B6%C4%9Frenci.pdf?v=2#page=3',
        },
        expected: { bucket: 'dokumanlar', storage_path: '2026/ek 1 öğrenci.pdf' },
      },
      {
        label: 'ESOGU Supabase authenticated URL (extensionless)',
        item: {
          url: 'https://wnuczjopfotkwgaqkdio.supabase.co/storage/v1/object/authenticated/kanit_dosyalari/u1/uzantisiz_kanit',
        },
        expected: { bucket: 'kanit_dosyalari', storage_path: 'u1/uzantisiz_kanit' },
      },
      {
        label: 'dosya_url fallback',
        item: { dosya_url: '/api/storage/dokumanlar/klasor/dosya.docx' },
        expected: { bucket: 'dokumanlar', storage_path: 'klasor/dosya.docx' },
      },
      {
        label: 'storagePath + bucket without URL',
        item: { bucket: 'kanit_dosyalari', storagePath: 'u1/belge.xlsx' },
        expected: { bucket: 'kanit_dosyalari', storage_path: 'u1/belge.xlsx' },
      },
      {
        label: 'benign double-encoded space (%2520)',
        item: { url: '/api/storage/kanit_dosyalari/u1/rapor%2520final.pdf' },
        expected: { bucket: 'kanit_dosyalari', storage_path: 'u1/rapor%20final.pdf' },
      },
    ];

    for (const tc of validCases) {
      const res = await client.query(
        'SELECT bucket, storage_path FROM public.extract_evidence_storage_key($1::jsonb)',
        [JSON.stringify(tc.item)]
      );
      assert.equal(res.rows.length, 1, `Valid case failed (${tc.label}): expected 1 row`);
      assert.deepEqual(res.rows[0], tc.expected, `Valid case mismatch (${tc.label})`);
    }
    console.log(`PASS [3] All ${validCases.length} valid path cases accepted.`);

    // 4. Test extract_evidence_storage_key: %5C, %255C, and other forbidden inputs rejected
    const rejectedCases = [
      { label: 'stage-1 encoded backslash (%5C) in proxy URL', item: { url: '/api/storage/kanit_dosyalari/u1/a%5Cb.pdf' } },
      { label: 'stage-1 lowercase encoded backslash (%5c)', item: { url: '/api/storage/kanit_dosyalari/u1/a%5cb.pdf' } },
      { label: 'stage-1 traversal + %5C', item: { url: '/api/storage/kanit_dosyalari/..%5Csecret.pdf' } },
      { label: 'stage-1 %5C in storagePath', item: { bucket: 'kanit_dosyalari', storagePath: 'u1/a%5Cb.pdf' } },
      { label: 'stage-1 %5C in Supabase URL', item: { url: 'https://wnuczjopfotkwgaqkdio.supabase.co/storage/v1/object/public/kanit_dosyalari/u1/a%5Cb.pdf' } },
      { label: 'stage-2 double-encoded backslash (%255C) in proxy URL', item: { url: '/api/storage/kanit_dosyalari/u1/a%255Cb.pdf' } },
      { label: 'stage-2 lowercase double-encoded backslash (%255c)', item: { url: '/api/storage/kanit_dosyalari/u1/a%255cb.pdf' } },
      { label: 'stage-2 traversal + %255C', item: { url: '/api/storage/kanit_dosyalari/..%255Csecret.pdf' } },
      { label: 'stage-2 %255C in storagePath', item: { bucket: 'kanit_dosyalari', storagePath: 'u1/a%255Cb.pdf' } },
      { label: 'raw backslash in proxy URL', item: { url: '/api/storage/kanit_dosyalari/u1/a\\b.pdf' } },
      { label: 'raw backslash in storagePath', item: { bucket: 'kanit_dosyalari', storagePath: 'u1/a\\b.pdf' } },
      { label: 'encoded forward slash (%2F)', item: { url: '/api/storage/kanit_dosyalari/u1/a%2Fb.pdf' } },
      { label: 'double-encoded forward slash (%252F)', item: { url: '/api/storage/kanit_dosyalari/u1/a%252Fb.pdf' } },
      { label: 'dot-dot traversal', item: { url: '/api/storage/kanit_dosyalari/u1/../secret.pdf' } },
      { label: 'encoded dot-dot (%2e%2e)', item: { url: '/api/storage/kanit_dosyalari/u1/%2e%2e/secret.pdf' } },
      { label: 'double-encoded dot-dot (%252e%252e)', item: { url: '/api/storage/kanit_dosyalari/u1/%252e%252e/secret.pdf' } },
      { label: 'control char (%00)', item: { url: '/api/storage/kanit_dosyalari/u1/a%00b.pdf' } },
      { label: 'double-encoded control char (%250A)', item: { url: '/api/storage/kanit_dosyalari/u1/a%250Ab.pdf' } },
      { label: 'double-encoded NUL (%2500) whose second decode returns NULL in PostgreSQL', item: { url: '/api/storage/kanit_dosyalari/u1/a%2500b.pdf' } },
      { label: 'foreign host proxy URL', item: { url: 'https://evil.example/api/storage/kanit_dosyalari/u1/a.pdf' } },
      { label: 'annotated_url only (must be ignored)', item: { annotated_url: '/api/storage/kanit_dosyalari/u1/a.pdf' } },
      { label: 'malformed percent escape (%ZZ)', item: { url: '/api/storage/kanit_dosyalari/u1/a%ZZb.pdf' } },
    ];

    for (const tc of rejectedCases) {
      const res = await client.query(
        'SELECT bucket, storage_path FROM public.extract_evidence_storage_key($1::jsonb)',
        [JSON.stringify(tc.item)]
      );
      assert.equal(
        res.rows.length,
        0,
        `Rejected case unexpectedly accepted (${tc.label}): ${JSON.stringify(res.rows)}`
      );
    }
    console.log(`PASS [4] All ${rejectedCases.length} malicious/invalid path cases (including %5C, %255C, and %2500) rejected.`);

    // 5. Test rename_evidence_display_name RPC + idempotency + is_locked + immutability
    const donemId = '11111111-1111-4111-8111-111111111111';
    const otherDonemId = '22222222-2222-4222-8222-222222222222';
    const userId = '33333333-3333-4333-8333-333333333333';
    const mappingId = '44444444-4444-4444-8444-444444444444';
    const otherMappingId = '55555555-5555-4555-8555-555555555555';
    const odrId = '66666666-6666-4666-8666-666666666666';
    const altOlcutId = 101;

    const targetUrl = '/api/storage/kanit_dosyalari/u1/kanit_planlama_1.pdf';
    const annotatedUrl = '/api/storage/kanit_dosyalari/u1/kanit_planlama_1_anno.pdf';
    const untouchedUrl = '/api/storage/kanit_dosyalari/u1/baska.pdf';

    await client.query(
      `INSERT INTO public.dosya_yetkilendirmeleri (id, bucket, storage_path, alt_olcut_id, donem_id, owner_id, original_url, metadata)
       VALUES ($1, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', $2, $3, $4, $5, '{}'::jsonb),
              ($6, 'kanit_dosyalari', 'u1/baska.pdf', 999, $7, $4, $8, '{"display_name":"BaskaOlcutAdi.pdf"}'::jsonb)`,
      [mappingId, altOlcutId, donemId, userId, targetUrl, otherMappingId, otherDonemId, untouchedUrl]
    );

    const initialPukoDocs = [
      {
        name: 'eski_ad.pdf',
        dosya_adi: 'eski_ad.pdf',
        url: targetUrl,
        annotated_url: annotatedUrl,
        storagePath: 'u1/kanit_planlama_1.pdf',
        bucket: 'kanit_dosyalari',
        evidence_no: 'K1',
        evidence_id: 'ev-1',
        size: 2048,
      },
      {
        name: 'dokunulmaz.pdf',
        url: untouchedUrl,
      },
    ];
    const initialOdrDocs = [
      {
        name: 'eski_ad.pdf',
        url: targetUrl,
        evidence_id: 'ev-1',
      },
    ];

    const pukoInsert = await client.query(
      `INSERT INTO public.puko_degerlendirmeleri (alt_olcut_id, donem_id, puko_asamasi, kanit_dosyalari, is_locked)
       VALUES ($1, $2, 'planlama', $3::jsonb, false) RETURNING id`,
      [altOlcutId, donemId, JSON.stringify(initialPukoDocs)]
    );
    const pukoId = pukoInsert.rows[0].id;

    await client.query(
      `INSERT INTO public.ozdegerlendirme_raporlari (id, alt_olcut_id, donem_id, kanitlar)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [odrId, String(altOlcutId), donemId, JSON.stringify(initialOdrDocs)]
    );

    // 5a. Normal rename via RPC
    const rpcRes1 = await client.query(
      `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean) AS result`,
      [donemId, altOlcutId, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', 'Yeni Kanit Adi.pdf', userId, false]
    );
    const r1 = rpcRes1.rows[0].result;
    assert.equal(r1.changed, true);
    assert.equal(r1.version, 1);
    assert.equal(r1.new_name, 'Yeni Kanit Adi.pdf');
    assert.equal(r1.updated_puko_count, 1);
    assert.equal(r1.updated_odr_count, 1);

    // Verify PUKÖ, ÖDR, mapping metadata, and immutability of url/bucket/storagePath/auth
    const pukoRow = (await client.query('SELECT kanit_dosyalari FROM public.puko_degerlendirmeleri WHERE id = $1', [pukoId])).rows[0];
    assert.equal(pukoRow.kanit_dosyalari[0].name, 'Yeni Kanit Adi.pdf');
    assert.equal(pukoRow.kanit_dosyalari[0].dosya_adi, 'Yeni Kanit Adi.pdf');
    assert.equal(pukoRow.kanit_dosyalari[0].url, targetUrl);
    assert.equal(pukoRow.kanit_dosyalari[0].annotated_url, annotatedUrl);
    assert.equal(pukoRow.kanit_dosyalari[0].storagePath, 'u1/kanit_planlama_1.pdf');
    assert.equal(pukoRow.kanit_dosyalari[0].bucket, 'kanit_dosyalari');
    assert.equal(pukoRow.kanit_dosyalari[0].evidence_no, 'K1');
    assert.equal(pukoRow.kanit_dosyalari[1].name, 'dokunulmaz.pdf');

    const odrRow = (await client.query('SELECT kanitlar FROM public.ozdegerlendirme_raporlari WHERE id = $1', [odrId])).rows[0];
    assert.equal(odrRow.kanitlar[0].name, 'Yeni Kanit Adi.pdf');
    assert.equal(odrRow.kanitlar[0].url, targetUrl);

    const mapRow = (await client.query('SELECT bucket, storage_path, alt_olcut_id, donem_id, owner_id, original_url, metadata FROM public.dosya_yetkilendirmeleri WHERE id = $1', [mappingId])).rows[0];
    assert.equal(mapRow.bucket, 'kanit_dosyalari');
    assert.equal(mapRow.storage_path, 'u1/kanit_planlama_1.pdf');
    assert.equal(mapRow.alt_olcut_id, altOlcutId);
    assert.equal(mapRow.donem_id, donemId);
    assert.equal(mapRow.owner_id, userId);
    assert.equal(mapRow.original_url, targetUrl);
    assert.equal(mapRow.metadata.display_name, 'Yeni Kanit Adi.pdf');
    assert.equal(mapRow.metadata.display_name_version, 1);

    const logCount1 = Number((await client.query('SELECT count(*) FROM public.system_islem_loglari')).rows[0].count);
    assert.equal(logCount1, 1);

    // 5b. Idempotency check
    const rpcRes2 = await client.query(
      `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean) AS result`,
      [donemId, altOlcutId, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', 'Yeni Kanit Adi.pdf', userId, false]
    );
    assert.equal(rpcRes2.rows[0].result.changed, false);
    assert.equal(rpcRes2.rows[0].result.version, 1);
    const logCount2 = Number((await client.query('SELECT count(*) FROM public.system_islem_loglari')).rows[0].count);
    assert.equal(logCount2, 1, 'Idempotent call must not insert duplicate audit log');

    // 5c. is_locked check: non-admin rejected, admin allowed
    await client.query('UPDATE public.puko_degerlendirmeleri SET is_locked = true WHERE id = $1', [pukoId]);
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean)`,
          [donemId, altOlcutId, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', 'Kilitli Deneme.pdf', userId, false]
        ),
      /E_PUKO_LOCKED/
    );
    const rpcAdmin = await client.query(
      `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean) AS result`,
      [donemId, altOlcutId, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', 'Admin Guncelleme.pdf', userId, true]
    );
    assert.equal(rpcAdmin.rows[0].result.changed, true);
    assert.equal(rpcAdmin.rows[0].result.version, 2);

    // 5d. Mapping mismatch, invalid input, and evidence not found rejected
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean)`,
          [donemId, 9999, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', 'Hata.pdf', userId, true]
        ),
      /E_MAPPING_MISMATCH/
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean)`,
          [donemId, altOlcutId, 'invalid_bucket', 'u1/kanit_planlama_1.pdf', 'Hata.pdf', userId, true]
        ),
      /E_INVALID_INPUT/
    );
    const orphanMappingId = '77777777-7777-4777-8777-777777777777';
    await client.query(
      `INSERT INTO public.dosya_yetkilendirmeleri (id, bucket, storage_path, alt_olcut_id, donem_id, owner_id, metadata)
       VALUES ($1, 'kanit_dosyalari', 'u1/bulunamayan.pdf', $2, $3, $4, '{}'::jsonb)`,
      [orphanMappingId, altOlcutId, donemId, userId]
    );
    await assert.rejects(
      () =>
        client.query(
          `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean)`,
          [donemId, altOlcutId, 'kanit_dosyalari', 'u1/bulunamayan.pdf', 'Hata.pdf', userId, true]
        ),
      /E_EVIDENCE_NOT_FOUND/
    );
    console.log('PASS [5] RPC rename, immutability, idempotency, is_locked, mismatch, invalid input, and not-found verified.');

    // 6. Test BEFORE INSERT/UPDATE triggers (stale-tab race protection + scope isolation + malformed ÖDR IDs)
    await client.query(
      `UPDATE public.puko_degerlendirmeleri
       SET kanit_dosyalari = $1::jsonb
       WHERE id = $2`,
      [
        JSON.stringify([
          { name: 'BAYAT_ESKI_AD.pdf', dosya_adi: 'BAYAT_ESKI_AD.pdf', url: targetUrl },
          { name: 'dokunulmaz.pdf', url: untouchedUrl }, // belongs to alt_olcut_id=999, otherDonemId -> must NOT overwrite!
        ]),
        pukoId,
      ]
    );
    const pukoAfterTrigger = (await client.query('SELECT kanit_dosyalari FROM public.puko_degerlendirmeleri WHERE id = $1', [pukoId])).rows[0];
    assert.equal(pukoAfterTrigger.kanit_dosyalari[0].name, 'Admin Guncelleme.pdf');
    assert.equal(pukoAfterTrigger.kanit_dosyalari[0].dosya_adi, 'Admin Guncelleme.pdf');
    assert.equal(pukoAfterTrigger.kanit_dosyalari[0].url, targetUrl);
    assert.equal(
      pukoAfterTrigger.kanit_dosyalari[1].name,
      'dokunulmaz.pdf',
      'Trigger must NOT overwrite evidence whose mapping belongs to another alt_olcut_id/donem_id'
    );

    await client.query(
      `UPDATE public.ozdegerlendirme_raporlari
       SET kanitlar = $1::jsonb
       WHERE id = $2`,
      [JSON.stringify([{ name: 'BAYAT_ODR_AD.pdf', url: targetUrl }]), odrId]
    );
    const odrAfterTrigger = (await client.query('SELECT kanitlar FROM public.ozdegerlendirme_raporlari WHERE id = $1', [odrId])).rows[0];
    assert.equal(odrAfterTrigger.kanitlar[0].name, 'Admin Guncelleme.pdf');
    assert.equal(odrAfterTrigger.kanitlar[0].url, targetUrl);

    const malformedOdrId = '88888888-8888-4888-8888-888888888888';
    await client.query(
      `INSERT INTO public.ozdegerlendirme_raporlari (id, alt_olcut_id, donem_id, kanitlar)
       VALUES ($1, 'not-an-int', 'not-a-uuid', $2::jsonb)`,
      [malformedOdrId, JSON.stringify([{ name: 'serbest.pdf', url: targetUrl }])]
    );
    const malformedOdrRow = (await client.query('SELECT kanitlar FROM public.ozdegerlendirme_raporlari WHERE id = $1', [malformedOdrId])).rows[0];
    assert.equal(malformedOdrRow.kanitlar[0].name, 'serbest.pdf');
    console.log('PASS [6] PUKÖ and ÖDR triggers sync authoritative names, enforce scope isolation, and handle non-numeric ÖDR IDs.');

    // 7. Real 2-connection concurrency test: RPC rename vs concurrent stale PUKÖ save
    const clientB = new Client({ connectionString: TEST_DATABASE_URL });
    await clientB.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT public.rename_evidence_display_name($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::boolean)`,
        [donemId, altOlcutId, 'kanit_dosyalari', 'u1/kanit_planlama_1.pdf', 'EsZamanliFinal.pdf', userId, true]
      );

      // Start concurrent stale save on connection B (waits on lock held by connection A)
      const concurrentSavePromise = clientB.query(
        `UPDATE public.puko_degerlendirmeleri
         SET kanit_dosyalari = $1::jsonb
         WHERE id = $2`,
        [JSON.stringify([{ name: 'ESKI_SEKME_YARISI.pdf', url: targetUrl }]), pukoId]
      );

      // Give connection B a brief window to enqueue behind the lock, then commit connection A
      await new Promise(resolve => setTimeout(resolve, 150));
      await client.query('COMMIT');
      await concurrentSavePromise;

      const afterRace = (await client.query('SELECT kanit_dosyalari FROM public.puko_degerlendirmeleri WHERE id = $1', [pukoId])).rows[0];
      assert.equal(
        afterRace.kanit_dosyalari[0].name,
        'EsZamanliFinal.pdf',
        'Concurrent stale save must not overwrite newly committed display_name'
      );
      console.log('PASS [7] 2-connection RPC vs concurrent stale save completed without deadlock or stale overwrite.');
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await clientB.end();
    }

    // 8. Verify function EXECUTE privileges
    const privRes = await client.query(`
      SELECT
        has_function_privilege('anon', 'public.rename_evidence_display_name(uuid,integer,text,text,text,uuid,boolean)', 'EXECUTE') AS anon_rpc,
        has_function_privilege('authenticated', 'public.rename_evidence_display_name(uuid,integer,text,text,text,uuid,boolean)', 'EXECUTE') AS auth_rpc,
        has_function_privilege('service_role', 'public.rename_evidence_display_name(uuid,integer,text,text,text,uuid,boolean)', 'EXECUTE') AS svc_rpc,
        has_function_privilege('anon', 'public.extract_evidence_storage_key(jsonb)', 'EXECUTE') AS anon_helper,
        has_function_privilege('authenticated', 'public.extract_evidence_storage_key(jsonb)', 'EXECUTE') AS auth_helper
    `);
    assert.equal(privRes.rows[0].anon_rpc, false);
    assert.equal(privRes.rows[0].auth_rpc, false);
    assert.equal(privRes.rows[0].svc_rpc, true);
    assert.equal(privRes.rows[0].anon_helper, false);
    assert.equal(privRes.rows[0].auth_helper, false);
    console.log('PASS [8] Function EXECUTE privileges verified (service_role only for RPC).');

    console.log('\nALL REAL POSTGRESQL MIGRATION, RPC & TRIGGER TESTS PASSED!');
  } finally {
    await client.end();
  }
}

runTests().catch(err => {
  console.error('POSTGRESQL MIGRATION TEST FAILED:', err);
  process.exit(1);
});
