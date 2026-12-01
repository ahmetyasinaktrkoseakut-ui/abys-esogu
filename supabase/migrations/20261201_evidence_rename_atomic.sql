-- =============================================================================
-- Kanıt Yeniden Adlandırma (Atomik İşlem + Yarış Korumalı Trigger)
-- Hedef: ESOGÜ İlahiyat ABYS
-- Dağıtım Sırası: Uygulama kodu deploy edilmeden ÖNCE bu migration çalıştırılmalıdır.
-- =============================================================================

-- 1. Diğer / yeni ortamlarda taşınabilirlik için kilit sütununu güvenceye al
ALTER TABLE public.puko_degerlendirmeleri
  ADD COLUMN IF NOT EXISTS is_locked boolean DEFAULT false;

-- 2. Sıkı UTF-8 percent-decode yardımcısı (bozuk kaçış veya geçersiz UTF-8'de NULL döner)
CREATE OR REPLACE FUNCTION public.url_decode_utf8(p_input text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_len integer := pg_catalog.length(p_input);
  v_i integer := 1;
  v_ch text;
  v_hex text;
  v_bytes bytea := ''::bytea;
BEGIN
  WHILE v_i <= v_len LOOP
    v_ch := pg_catalog.substr(p_input, v_i, 1);
    IF v_ch = '%' THEN
      IF v_i + 2 > v_len THEN
        RETURN NULL;
      END IF;
      v_hex := pg_catalog.substr(p_input, v_i + 1, 2);
      IF v_hex !~ '^[0-9a-fA-F]{2}$' THEN
        RETURN NULL;
      END IF;
      v_bytes := v_bytes || pg_catalog.decode(v_hex, 'hex');
      v_i := v_i + 3;
    ELSE
      v_bytes := v_bytes || pg_catalog.convert_to(v_ch, 'UTF8');
      v_i := v_i + 1;
    END IF;
  END LOOP;

  RETURN pg_catalog.convert_from(v_bytes, 'UTF8');
EXCEPTION
  WHEN others THEN
    RETURN NULL;
END;
$$;

-- 3. Saf SQL kanıt URL / storagePath çıkarıcı (host doğrulamalı, annotated_url okumaz)
CREATE OR REPLACE FUNCTION public.extract_evidence_storage_key(p_item jsonb)
RETURNS TABLE(bucket text, storage_path text)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_raw text;
  v_without_hash text;
  v_without_query text;
  v_scheme_rest text;
  v_host text;
  v_path_slice text;
  v_bucket text;
  v_raw_path text;
  v_raw_bucket text;
  v_sp text;
  v_segments text[];
  v_seg text;
  v_dec1 text;
  v_dec2 text;
  v_decoded_segs text[] := ARRAY[]::text[];
  v_idx integer := 0;
  v_match text[];
BEGIN
  IF p_item IS NULL OR pg_catalog.jsonb_typeof(p_item) <> 'object' THEN
    RETURN;
  END IF;

  -- Birincil URL alanlarını kontrol et (annotated_url kesinlikle okunmaz)
  v_raw := pg_catalog.btrim(COALESCE(
    NULLIF(pg_catalog.btrim(p_item->>'url'), ''),
    NULLIF(pg_catalog.btrim(p_item->>'dosya_url'), ''),
    ''
  ));

  IF v_raw <> '' THEN
    IF v_raw ~ '[\x00-\x1F\x7F]' THEN
      RETURN;
    END IF;

    v_without_hash := pg_catalog.split_part(v_raw, '#', 1);
    v_without_query := pg_catalog.split_part(v_without_hash, '?', 1);

    IF v_without_query ~* '^https?://' THEN
      v_scheme_rest := pg_catalog.regexp_replace(v_without_query, '^https?://', '', 'i');
      IF POSITION('/' IN v_scheme_rest) = 0 THEN
        RETURN;
      END IF;
      v_host := pg_catalog.lower(pg_catalog.split_part(v_scheme_rest, '/', 1));
      v_path_slice := pg_catalog.substr(v_scheme_rest, pg_catalog.length(v_host) + 1);
    ELSIF pg_catalog.left(v_without_query, 1) = '/' THEN
      v_host := NULL;
      v_path_slice := v_without_query;
    ELSE
      RETURN;
    END IF;

    IF v_path_slice ~ '[\x00-\x1F\x7F\\]' OR pg_catalog.left(v_path_slice, 2) = '//' OR v_path_slice LIKE '%//%' THEN
      RETURN;
    END IF;

    -- Proxy yolu: göreli ise host aranmaz; mutlak ise yalnız izinli uygulama hostları kabul edilir
    IF v_path_slice LIKE '/api/storage/%' THEN
      IF v_host IS NOT NULL AND v_host NOT IN (
        'abys.ilahiyat.ogu.edu.tr',
        'abys-ivory.vercel.app',
        'localhost:3000',
        '127.0.0.1:3000'
      ) THEN
        RETURN;
      END IF;
      v_match := pg_catalog.regexp_match(v_path_slice, '^/api/storage/([^/]+)/(.+)$');
      IF v_match IS NULL THEN
        RETURN;
      END IF;
      v_raw_bucket := v_match[1];
      v_raw_path := v_match[2];
    -- Eski Supabase Storage URL'si: yalnız ESOGÜ Supabase host'u kabul edilir
    ELSIF v_host = 'wnuczjopfotkwgaqkdio.supabase.co' AND v_without_query ~* '^https://' AND v_path_slice LIKE '/storage/v1/object/%' THEN
      v_match := pg_catalog.regexp_match(
        v_path_slice,
        '^/storage/v1/object/(?:(?:public|sign|authenticated)/)?([^/]+)/(.+)$'
      );
      IF v_match IS NULL THEN
        RETURN;
      END IF;
      v_raw_bucket := v_match[1];
      v_raw_path := v_match[2];
    ELSE
      RETURN;
    END IF;

    v_bucket := public.url_decode_utf8(v_raw_bucket);
    IF v_bucket IS NULL OR v_bucket NOT IN ('dokumanlar', 'kanit_dosyalari') THEN
      RETURN;
    END IF;
  ELSE
    -- Birincil URL yoksa yalın storagePath + açık bucket kontrolü
    v_sp := pg_catalog.btrim(COALESCE(p_item->>'storagePath', ''));
    v_bucket := pg_catalog.btrim(COALESCE(p_item->>'bucket', ''));
    IF v_sp = '' OR v_bucket NOT IN ('dokumanlar', 'kanit_dosyalari') THEN
      RETURN;
    END IF;
    IF pg_catalog.left(v_sp, 1) = '/' OR v_sp LIKE '%//%' OR v_sp ~ '[\x00-\x1F\x7F\\]' THEN
      RETURN;
    END IF;
    v_raw_path := v_sp;
  END IF;

  -- Segment bazlı traversal ve percent-decode denetimi
  v_segments := pg_catalog.string_to_array(v_raw_path, '/');
  IF v_segments IS NULL OR pg_catalog.array_length(v_segments, 1) IS NULL THEN
    RETURN;
  END IF;

  FOREACH v_seg IN ARRAY v_segments LOOP
    v_idx := v_idx + 1;
    IF v_seg IS NULL OR v_seg = '' OR v_seg IN ('.', '..') THEN
      RETURN;
    END IF;

    v_dec1 := public.url_decode_utf8(v_seg);
    IF v_dec1 IS NULL
       OR v_dec1 = ''
       OR v_dec1 IN ('.', '..')
       OR v_dec1 LIKE '%/%'
       OR POSITION(pg_catalog.chr(92) IN v_dec1) > 0
       OR v_dec1 ~ '[\x00-\x1F\x7F]'
       OR (v_idx = 1 AND v_dec1 ~* '^(javascript|data):') THEN
      RETURN;
    END IF;

    IF v_dec1 ~ '%[0-9a-fA-F]{2}' THEN
      v_dec2 := public.url_decode_utf8(v_dec1);
      IF v_dec2 IS NULL THEN
        RETURN;
      END IF;
      IF (
        v_dec2 = ''
        OR v_dec2 IN ('.', '..')
        OR v_dec2 LIKE '%/%'
        OR POSITION(pg_catalog.chr(92) IN v_dec2) > 0
        OR v_dec2 ~ '[\x00-\x1F\x7F]'
      ) THEN
        RETURN;
      END IF;
    END IF;

    v_decoded_segs := v_decoded_segs || v_dec1;
  END LOOP;

  bucket := v_bucket;
  storage_path := pg_catalog.array_to_string(v_decoded_segs, '/');
  RETURN NEXT;
END;
$$;

-- 4. Atomik Kanıt Yeniden Adlandırma RPC'si
-- Kilit sırası (Trigger ile uyumlu): PUKÖ (ORDER BY id ASC) -> ÖDR (ORDER BY id ASC) -> dosya_yetkilendirmeleri
CREATE OR REPLACE FUNCTION public.rename_evidence_display_name(
  p_donem_id uuid,
  p_alt_olcut_id integer,
  p_bucket text,
  p_storage_path text,
  p_new_name text,
  p_user_id uuid,
  p_is_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_mapping record;
  v_puko record;
  v_odr record;
  v_elem jsonb;
  v_new_elem jsonb;
  v_arr jsonb;
  v_elem_bucket text;
  v_elem_path text;
  v_total_matched integer := 0;
  v_any_diff boolean := false;
  v_row_changed boolean;
  v_puko_updated integer := 0;
  v_odr_updated integer := 0;
  v_puko_ids integer[] := ARRAY[]::integer[];
  v_odr_ids uuid[] := ARRAY[]::uuid[];
  v_old_names text[] := ARRAY[]::text[];
  v_cur_name text;
  v_cur_version integer := 0;
  v_next_version integer := 1;
  v_now text := pg_catalog.to_char(pg_catalog.clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
  IF p_donem_id IS NULL OR p_alt_olcut_id IS NULL
     OR COALESCE(p_bucket, '') NOT IN ('dokumanlar', 'kanit_dosyalari')
     OR pg_catalog.btrim(COALESCE(p_storage_path, '')) = ''
     OR pg_catalog.btrim(COALESCE(p_new_name, '')) = '' THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  SET LOCAL lock_timeout = '3000ms';
  PERFORM pg_catalog.set_config('app.evidence_rename_tx', 'on', true);

  -- 4a. Önce ilgili alt ölçüt + dönem PUKÖ satırlarını sıralı kilitle
  FOR v_puko IN
    SELECT id, kanit_dosyalari, is_locked
    FROM public.puko_degerlendirmeleri
    WHERE alt_olcut_id = p_alt_olcut_id
      AND donem_id = p_donem_id
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    NULL;
  END LOOP;

  -- 4b. Ardından ÖDR satırlarını sıralı kilitle
  FOR v_odr IN
    SELECT id, kanitlar
    FROM public.ozdegerlendirme_raporlari
    WHERE alt_olcut_id = p_alt_olcut_id::text
      AND donem_id = p_donem_id::text
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    NULL;
  END LOOP;

  -- 4c. En son hedef dosya yetkilendirme satırını kilitle
  SELECT id, alt_olcut_id, donem_id, metadata
  INTO v_mapping
  FROM public.dosya_yetkilendirmeleri
  WHERE bucket = p_bucket
    AND storage_path = p_storage_path
  FOR UPDATE;

  IF v_mapping.id IS NULL
     OR v_mapping.alt_olcut_id IS DISTINCT FROM p_alt_olcut_id
     OR v_mapping.donem_id IS DISTINCT FROM p_donem_id THEN
    RAISE EXCEPTION 'E_MAPPING_MISMATCH';
  END IF;

  IF COALESCE(v_mapping.metadata->>'display_name_version', '') ~ '^[0-9]+$' THEN
    v_cur_version := (v_mapping.metadata->>'display_name_version')::integer;
  END IF;

  -- 4d. Kilitlenmiş PUKÖ satırlarında eşleşme ve kilit kontrolü
  FOR v_puko IN
    SELECT id, kanit_dosyalari, is_locked
    FROM public.puko_degerlendirmeleri
    WHERE alt_olcut_id = p_alt_olcut_id
      AND donem_id = p_donem_id
    ORDER BY id ASC
  LOOP
    IF v_puko.kanit_dosyalari IS NULL OR pg_catalog.jsonb_typeof(v_puko.kanit_dosyalari) <> 'array' THEN
      CONTINUE;
    END IF;

    v_arr := '[]'::jsonb;
    v_row_changed := false;

    FOR v_elem IN
      SELECT value FROM pg_catalog.jsonb_array_elements(v_puko.kanit_dosyalari)
    LOOP
      v_elem_bucket := NULL;
      v_elem_path := NULL;
      SELECT k.bucket, k.storage_path INTO v_elem_bucket, v_elem_path
      FROM public.extract_evidence_storage_key(v_elem) AS k
      LIMIT 1;

      IF v_elem_bucket = p_bucket AND v_elem_path = p_storage_path THEN
        IF NOT COALESCE(p_is_admin, false) AND COALESCE(v_puko.is_locked, false) THEN
          RAISE EXCEPTION 'E_PUKO_LOCKED';
        END IF;

        v_total_matched := v_total_matched + 1;
        v_cur_name := COALESCE(NULLIF(v_elem->>'name', ''), NULLIF(v_elem->>'dosya_adi', ''), '');
        IF v_cur_name <> '' AND NOT (v_cur_name = ANY(v_old_names)) THEN
          v_old_names := v_old_names || v_cur_name;
        END IF;

        IF (v_elem->>'name') IS DISTINCT FROM p_new_name
           OR ((v_elem ? 'dosya_adi') AND (v_elem->>'dosya_adi') IS DISTINCT FROM p_new_name) THEN
          v_any_diff := true;
          v_row_changed := true;
          v_new_elem := pg_catalog.jsonb_set(v_elem, '{name}', pg_catalog.to_jsonb(p_new_name), true);
          IF v_new_elem ? 'dosya_adi' THEN
            v_new_elem := pg_catalog.jsonb_set(v_new_elem, '{dosya_adi}', pg_catalog.to_jsonb(p_new_name), false);
          END IF;
        ELSE
          v_new_elem := v_elem;
        END IF;
      ELSE
        v_new_elem := v_elem;
      END IF;

      v_arr := v_arr || pg_catalog.jsonb_build_array(v_new_elem);
    END LOOP;

    IF v_row_changed THEN
      UPDATE public.puko_degerlendirmeleri
      SET kanit_dosyalari = v_arr
      WHERE id = v_puko.id;

      v_puko_updated := v_puko_updated + 1;
      v_puko_ids := v_puko_ids || v_puko.id;
    END IF;
  END LOOP;

  -- 4e. Kilitlenmiş ÖDR satırlarında eşleşme ve güncelleme
  FOR v_odr IN
    SELECT id, kanitlar
    FROM public.ozdegerlendirme_raporlari
    WHERE alt_olcut_id = p_alt_olcut_id::text
      AND donem_id = p_donem_id::text
    ORDER BY id ASC
  LOOP
    IF v_odr.kanitlar IS NULL OR pg_catalog.jsonb_typeof(v_odr.kanitlar) <> 'array' THEN
      CONTINUE;
    END IF;

    v_arr := '[]'::jsonb;
    v_row_changed := false;

    FOR v_elem IN
      SELECT value FROM pg_catalog.jsonb_array_elements(v_odr.kanitlar)
    LOOP
      v_elem_bucket := NULL;
      v_elem_path := NULL;
      SELECT k.bucket, k.storage_path INTO v_elem_bucket, v_elem_path
      FROM public.extract_evidence_storage_key(v_elem) AS k
      LIMIT 1;

      IF v_elem_bucket = p_bucket AND v_elem_path = p_storage_path THEN
        v_total_matched := v_total_matched + 1;
        v_cur_name := COALESCE(NULLIF(v_elem->>'name', ''), NULLIF(v_elem->>'dosya_adi', ''), '');
        IF v_cur_name <> '' AND NOT (v_cur_name = ANY(v_old_names)) THEN
          v_old_names := v_old_names || v_cur_name;
        END IF;

        IF (v_elem->>'name') IS DISTINCT FROM p_new_name
           OR ((v_elem ? 'dosya_adi') AND (v_elem->>'dosya_adi') IS DISTINCT FROM p_new_name) THEN
          v_any_diff := true;
          v_row_changed := true;
          v_new_elem := pg_catalog.jsonb_set(v_elem, '{name}', pg_catalog.to_jsonb(p_new_name), true);
          IF v_new_elem ? 'dosya_adi' THEN
            v_new_elem := pg_catalog.jsonb_set(v_new_elem, '{dosya_adi}', pg_catalog.to_jsonb(p_new_name), false);
          END IF;
        ELSE
          v_new_elem := v_elem;
        END IF;
      ELSE
        v_new_elem := v_elem;
      END IF;

      v_arr := v_arr || pg_catalog.jsonb_build_array(v_new_elem);
    END LOOP;

    IF v_row_changed THEN
      UPDATE public.ozdegerlendirme_raporlari
      SET kanitlar = v_arr
      WHERE id = v_odr.id;

      v_odr_updated := v_odr_updated + 1;
      v_odr_ids := v_odr_ids || v_odr.id;
    END IF;
  END LOOP;

  IF v_total_matched = 0 THEN
    RAISE EXCEPTION 'E_EVIDENCE_NOT_FOUND';
  END IF;

  -- Idempotency: tüm eşleşen satırlar ve metadata zaten aynı addaysa no-op dön
  IF NOT v_any_diff AND (v_mapping.metadata->>'display_name') IS NOT DISTINCT FROM p_new_name THEN
    RETURN pg_catalog.jsonb_build_object(
      'changed', false,
      'version', v_cur_version,
      'new_name', p_new_name,
      'updated_puko_count', 0,
      'updated_odr_count', 0,
      'old_names', '[]'::jsonb
    );
  END IF;

  v_next_version := v_cur_version + 1;

  UPDATE public.dosya_yetkilendirmeleri
  SET metadata = COALESCE(metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
    'display_name', p_new_name,
    'display_name_version', v_next_version,
    'display_name_updated_at', v_now
  )
  WHERE id = v_mapping.id;

  INSERT INTO public.system_islem_loglari (
    user_id,
    islem_tipi,
    tablo_adi,
    kayit_id,
    eski_veri,
    yeni_veri
  ) VALUES (
    p_user_id,
    'KANIT_YENIDEN_ADLANDIR',
    'puko_degerlendirmeleri',
    p_alt_olcut_id::text,
    pg_catalog.jsonb_build_object(
      'donem_id', p_donem_id,
      'alt_olcut_id', p_alt_olcut_id,
      'storage_key', p_bucket || '/' || p_storage_path,
      'old_names', pg_catalog.to_jsonb(v_old_names),
      'previous_version', v_cur_version
    ),
    pg_catalog.jsonb_build_object(
      'donem_id', p_donem_id,
      'alt_olcut_id', p_alt_olcut_id,
      'storage_key', p_bucket || '/' || p_storage_path,
      'new_name', p_new_name,
      'version', v_next_version,
      'updated_puko_ids', pg_catalog.to_jsonb(v_puko_ids),
      'updated_odr_ids', pg_catalog.to_jsonb(v_odr_ids)
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'changed', true,
    'version', v_next_version,
    'new_name', p_new_name,
    'updated_puko_count', v_puko_updated,
    'updated_odr_count', v_odr_updated,
    'old_names', pg_catalog.to_jsonb(v_old_names)
  );
END;
$$;

-- 5. Eski Sekme Yarış Koruması Trigger'ı (SECURITY DEFINER + FOR SHARE kilidi)
CREATE OR REPLACE FUNCTION public.sync_authoritative_evidence_names()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_raw_arr jsonb;
  v_alt_olcut_id integer;
  v_donem_id uuid;
  v_elem jsonb;
  v_new_elem jsonb;
  v_out_arr jsonb := '[]'::jsonb;
  v_bucket text;
  v_path text;
  v_keys_b text[] := ARRAY[]::text[];
  v_keys_p text[] := ARRAY[]::text[];
  v_auth_map jsonb := '{}'::jsonb;
  v_rec record;
  v_auth_name text;
BEGIN
  -- NULL-güvenli kontrol: RPC içinde transaction-local bayrak 'on' ise doğrudan geç
  IF pg_catalog.current_setting('app.evidence_rename_tx', true) IS NOT DISTINCT FROM 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'puko_degerlendirmeleri' THEN
    v_raw_arr := NEW.kanit_dosyalari;
    v_alt_olcut_id := NEW.alt_olcut_id;
    v_donem_id := NEW.donem_id;
  ELSIF TG_TABLE_NAME = 'ozdegerlendirme_raporlari' THEN
    v_raw_arr := NEW.kanitlar;
    IF COALESCE(NEW.alt_olcut_id, '') !~ '^[0-9]+$'
       OR COALESCE(NEW.donem_id, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN NEW;
    END IF;
    v_alt_olcut_id := NEW.alt_olcut_id::integer;
    v_donem_id := NEW.donem_id::uuid;
  ELSE
    RETURN NEW;
  END IF;

  IF v_alt_olcut_id IS NULL OR v_donem_id IS NULL
     OR v_raw_arr IS NULL OR pg_catalog.jsonb_typeof(v_raw_arr) <> 'array' THEN
    RETURN NEW;
  END IF;

  -- Öğelerden benzersiz geçerli (bucket, storage_path) çiftlerini topla
  FOR v_elem IN
    SELECT value FROM pg_catalog.jsonb_array_elements(v_raw_arr)
  LOOP
    v_bucket := NULL;
    v_path := NULL;
    SELECT k.bucket, k.storage_path INTO v_bucket, v_path
    FROM public.extract_evidence_storage_key(v_elem) AS k
    LIMIT 1;

    IF v_bucket IS NOT NULL AND v_path IS NOT NULL THEN
      v_keys_b := v_keys_b || v_bucket;
      v_keys_p := v_keys_p || v_path;
    END IF;
  END LOOP;

  IF pg_catalog.array_length(v_keys_b, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  SET LOCAL lock_timeout = '3000ms';

  -- Eşleşen yetkilendirme satırlarını deterministik sırada FOR SHARE ile kilitle ve kapsama göre filtrele
  FOR v_rec IN
    WITH pairs AS (
      SELECT DISTINCT u.b, u.p
      FROM UNNEST(v_keys_b, v_keys_p) AS u(b, p)
    )
    SELECT dy.bucket, dy.storage_path, dy.metadata->>'display_name' AS auth_name
    FROM public.dosya_yetkilendirmeleri AS dy
    INNER JOIN pairs ON dy.bucket = pairs.b AND dy.storage_path = pairs.p
    WHERE dy.alt_olcut_id = v_alt_olcut_id
      AND dy.donem_id = v_donem_id
      AND COALESCE(dy.metadata->>'display_name', '') <> ''
    ORDER BY dy.bucket ASC, dy.storage_path ASC
    FOR SHARE OF dy
  LOOP
    v_auth_map := v_auth_map || pg_catalog.jsonb_build_object(v_rec.bucket || '/' || v_rec.storage_path, v_rec.auth_name);
  END LOOP;

  IF v_auth_map = '{}'::jsonb THEN
    RETURN NEW;
  END IF;

  FOR v_elem IN
    SELECT value FROM pg_catalog.jsonb_array_elements(v_raw_arr)
  LOOP
    v_bucket := NULL;
    v_path := NULL;
    SELECT k.bucket, k.storage_path INTO v_bucket, v_path
    FROM public.extract_evidence_storage_key(v_elem) AS k
    LIMIT 1;

    v_new_elem := v_elem;
    IF v_bucket IS NOT NULL AND v_path IS NOT NULL THEN
      v_auth_name := v_auth_map->>(v_bucket || '/' || v_path);
      IF v_auth_name IS NOT NULL AND v_auth_name <> '' THEN
        v_new_elem := pg_catalog.jsonb_set(v_new_elem, '{name}', pg_catalog.to_jsonb(v_auth_name), true);
        IF v_new_elem ? 'dosya_adi' THEN
          v_new_elem := pg_catalog.jsonb_set(v_new_elem, '{dosya_adi}', pg_catalog.to_jsonb(v_auth_name), false);
        END IF;
      END IF;
    END IF;

    v_out_arr := v_out_arr || pg_catalog.jsonb_build_array(v_new_elem);
  END LOOP;

  IF TG_TABLE_NAME = 'puko_degerlendirmeleri' THEN
    NEW.kanit_dosyalari := v_out_arr;
  ELSE
    NEW.kanitlar := v_out_arr;
  END IF;

  RETURN NEW;
END;
$$;

-- 6. Trigger bağlantıları
DROP TRIGGER IF EXISTS trg_puko_sync_evidence_names ON public.puko_degerlendirmeleri;
CREATE TRIGGER trg_puko_sync_evidence_names
  BEFORE INSERT OR UPDATE OF kanit_dosyalari
  ON public.puko_degerlendirmeleri
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_authoritative_evidence_names();

DROP TRIGGER IF EXISTS trg_odr_sync_evidence_names ON public.ozdegerlendirme_raporlari;
CREATE TRIGGER trg_odr_sync_evidence_names
  BEFORE INSERT OR UPDATE OF kanitlar
  ON public.ozdegerlendirme_raporlari
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_authoritative_evidence_names();

-- 7. Fonksiyon izin kısıtları
REVOKE ALL ON FUNCTION public.url_decode_utf8(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.extract_evidence_storage_key(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_authoritative_evidence_names() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rename_evidence_display_name(uuid, integer, text, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rename_evidence_display_name(uuid, integer, text, text, text, uuid, boolean) TO service_role;
