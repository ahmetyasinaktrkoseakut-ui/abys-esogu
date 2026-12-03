-- =============================================================================
-- ÖDR -> PUKÖ Kanıt Bağlama ve 3 Yollu Güvenli Kanıt Birleştirme RPC'leri
-- Hedef: ESOGÜ İlahiyat ABYS
-- Dağıtım Sırası: Uygulama kodu deploy edilmeden ÖNCE (20261201 sonrası) uygulanmalıdır.
-- =============================================================================

-- 1. Kanıt öğesi için deterministik 3 kademeli kimlik üretici
-- Sıra: (1) evidence_id -> (2) kanonik storageKey -> (3) normalize edilmiş harici URL
CREATE OR REPLACE FUNCTION public.compute_evidence_identity(p_item jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ev_id text;
  v_bucket text;
  v_path text;
  v_raw text;
  v_without_hash text;
  v_scheme_rest text;
  v_slash_pos integer;
  v_scheme text;
  v_host text;
  v_rest text;
BEGIN
  IF p_item IS NULL OR pg_catalog.jsonb_typeof(p_item) <> 'object' THEN
    RETURN NULL;
  END IF;

  v_ev_id := NULLIF(pg_catalog.btrim(COALESCE(p_item->>'evidence_id', '')), '');
  IF v_ev_id IS NOT NULL THEN
    IF v_ev_id ~ '[\x00-\x1F\x7F]' THEN
      RETURN NULL;
    END IF;
    RETURN 'id:' || v_ev_id;
  END IF;

  SELECT k.bucket, k.storage_path INTO v_bucket, v_path
  FROM public.extract_evidence_storage_key(p_item) AS k
  LIMIT 1;

  IF v_bucket IS NOT NULL AND v_path IS NOT NULL THEN
    RETURN 'key:' || v_bucket || '/' || v_path;
  END IF;

  -- 3. Harici bağlantı (depolama URL'si olmayan http/https bağlantılar)
  v_raw := pg_catalog.btrim(COALESCE(
    NULLIF(pg_catalog.btrim(p_item->>'url'), ''),
    NULLIF(pg_catalog.btrim(p_item->>'dosya_url'), ''),
    ''
  ));
  IF v_raw = '' OR v_raw ~ '[\x00-\x1F\x7F\s]' THEN
    RETURN NULL;
  END IF;

  IF v_raw !~* '^https?://' THEN
    RETURN NULL;
  END IF;

  v_without_hash := pg_catalog.split_part(v_raw, '#', 1);
  v_scheme := pg_catalog.lower(pg_catalog.split_part(v_without_hash, '://', 1));
  v_scheme_rest := pg_catalog.regexp_replace(v_without_hash, '^https?://', '', 'i');
  IF v_scheme_rest = '' THEN
    RETURN NULL;
  END IF;

  v_slash_pos := POSITION('/' IN v_scheme_rest);
  IF v_slash_pos = 0 THEN
    v_host := pg_catalog.lower(v_scheme_rest);
    v_rest := '';
  ELSE
    v_host := pg_catalog.lower(pg_catalog.substr(v_scheme_rest, 1, v_slash_pos - 1));
    v_rest := pg_catalog.substr(v_scheme_rest, v_slash_pos);
  END IF;

  IF v_host = '' THEN
    RETURN NULL;
  END IF;

  -- Bozuk/izin verilmeyen dahili depolama yollarını harici URL olarak kabul etme
  IF v_rest LIKE '/api/storage/%'
     OR v_rest LIKE '/storage/v1/object/%'
     OR v_host IN ('abys.ilahiyat.ogu.edu.tr', 'abys-ivory.vercel.app', 'wnuczjopfotkwgaqkdio.supabase.co') THEN
    RETURN NULL;
  END IF;

  RETURN 'url:' || v_scheme || '://' || v_host || v_rest;
END;
$$;

-- 2. Kilit altındaki DB kanıt dizisiyle istemci farkını güvenli birleştiren 3 yollu yardımcı
CREATE OR REPLACE FUNCTION public.merge_evidence_arrays_3way(
  p_db_items jsonb,
  p_client_items jsonb,
  p_base_identities jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_db_arr jsonb := COALESCE(p_db_items, '[]'::jsonb);
  v_client_arr jsonb := COALESCE(p_client_items, '[]'::jsonb);
  v_base_set text[] := ARRAY[]::text[];
  v_base_elem jsonb;
  v_base_str text;
  v_item jsonb;
  v_id_tok text;
  v_key_tok text;
  v_primary text;
  v_bucket text;
  v_path text;
  v_matched_client jsonb;
  v_c_item jsonb;
  v_c_id_tok text;
  v_c_key_tok text;
  v_c_primary text;
  v_c_bucket text;
  v_c_path text;
  v_in_base boolean;
  v_emitted_tokens text[] := ARRAY[]::text[];
  v_seen_client_keys text[] := ARRAY[]::text[];
  v_out jsonb := '[]'::jsonb;
  v_match_count integer;
  v_is_dup boolean;
BEGIN
  IF pg_catalog.jsonb_typeof(v_db_arr) <> 'array' THEN
    RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
  END IF;

  IF pg_catalog.jsonb_typeof(v_client_arr) <> 'array' THEN
    RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
  END IF;

  -- base_evidence_identities her zaman geçerli bir string dizisi olmak zorundadır
  IF p_base_identities IS NULL OR pg_catalog.jsonb_typeof(p_base_identities) <> 'array' THEN
    RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
  END IF;

  -- Boş temel liste, mevcut DB öğeleri varken istemcinin gördüğü temel olduğunu kanıtlamaz.
  -- Eski/bozuk istemci state'inin kanıtları sessizce koruyup silmeyi yutmasını önlemek için çakışma ver.
  IF pg_catalog.jsonb_array_length(v_db_arr) > 0
     AND pg_catalog.jsonb_array_length(p_base_identities) = 0 THEN
    RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
  END IF;

  FOR v_base_elem IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_base_identities)
  LOOP
    IF pg_catalog.jsonb_typeof(v_base_elem) <> 'string' THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;
    v_base_str := pg_catalog.btrim(v_base_elem #>> '{}');
    IF v_base_str = '' OR v_base_str !~ '^(id|key|url):' THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;
    IF NOT (v_base_str = ANY(v_base_set)) THEN
      v_base_set := v_base_set || v_base_str;
    END IF;
  END LOOP;

  -- Tüm istemci öğelerinin kimlikleri çözülebilir ve tekil olmalıdır
  FOR v_c_item IN
    SELECT value FROM pg_catalog.jsonb_array_elements(v_client_arr)
  LOOP
    v_c_primary := public.compute_evidence_identity(v_c_item);
    IF v_c_primary IS NULL THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;
    v_c_id_tok := NULLIF(pg_catalog.btrim(COALESCE(v_c_item->>'evidence_id', '')), '');
    IF v_c_id_tok IS NOT NULL THEN v_c_id_tok := 'id:' || v_c_id_tok; END IF;
    v_c_bucket := NULL;
    v_c_path := NULL;
    SELECT k.bucket, k.storage_path INTO v_c_bucket, v_c_path
    FROM public.extract_evidence_storage_key(v_c_item) AS k
    LIMIT 1;
    v_c_key_tok := CASE WHEN v_c_bucket IS NOT NULL THEN 'key:' || v_c_bucket || '/' || v_c_path ELSE NULL END;

    IF v_c_primary = ANY(v_seen_client_keys)
       OR (v_c_id_tok IS NOT NULL AND v_c_id_tok = ANY(v_seen_client_keys))
       OR (v_c_key_tok IS NOT NULL AND v_c_key_tok = ANY(v_seen_client_keys)) THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;

    v_seen_client_keys := v_seen_client_keys || v_c_primary;
    IF v_c_id_tok IS NOT NULL AND v_c_id_tok <> v_c_primary THEN
      v_seen_client_keys := v_seen_client_keys || v_c_id_tok;
    END IF;
    IF v_c_key_tok IS NOT NULL AND v_c_key_tok <> v_c_primary THEN
      v_seen_client_keys := v_seen_client_keys || v_c_key_tok;
    END IF;
  END LOOP;

  -- 1. Geçiş: DB'deki mevcut her kanıtı 3 yollu kurala göre değerlendir
  FOR v_item IN
    SELECT value FROM pg_catalog.jsonb_array_elements(v_db_arr)
  LOOP
    v_primary := public.compute_evidence_identity(v_item);
    IF v_primary IS NULL THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;

    v_id_tok := NULLIF(pg_catalog.btrim(COALESCE(v_item->>'evidence_id', '')), '');
    IF v_id_tok IS NOT NULL THEN v_id_tok := 'id:' || v_id_tok; END IF;
    v_bucket := NULL;
    v_path := NULL;
    SELECT k.bucket, k.storage_path INTO v_bucket, v_path
    FROM public.extract_evidence_storage_key(v_item) AS k
    LIMIT 1;
    v_key_tok := CASE WHEN v_bucket IS NOT NULL THEN 'key:' || v_bucket || '/' || v_path ELSE NULL END;

    v_in_base := (
      v_primary = ANY(v_base_set)
      OR (v_id_tok IS NOT NULL AND v_id_tok = ANY(v_base_set))
      OR (v_key_tok IS NOT NULL AND v_key_tok = ANY(v_base_set))
    );

    -- İstemci listesinde eşleşen kaydı bul (evidence_id öncelikli, yoksa storageKey / primary)
    v_matched_client := NULL;
    v_match_count := 0;
    FOR v_c_item IN
      SELECT value FROM pg_catalog.jsonb_array_elements(v_client_arr)
    LOOP
      v_c_primary := public.compute_evidence_identity(v_c_item);
      v_c_id_tok := NULLIF(pg_catalog.btrim(COALESCE(v_c_item->>'evidence_id', '')), '');
      IF v_c_id_tok IS NOT NULL THEN v_c_id_tok := 'id:' || v_c_id_tok; END IF;
      v_c_bucket := NULL;
      v_c_path := NULL;
      SELECT k.bucket, k.storage_path INTO v_c_bucket, v_c_path
      FROM public.extract_evidence_storage_key(v_c_item) AS k
      LIMIT 1;
      v_c_key_tok := CASE WHEN v_c_bucket IS NOT NULL THEN 'key:' || v_c_bucket || '/' || v_c_path ELSE NULL END;

      IF (v_id_tok IS NOT NULL AND v_c_id_tok IS NOT NULL AND v_id_tok = v_c_id_tok)
         OR (v_key_tok IS NOT NULL AND v_c_key_tok IS NOT NULL AND v_key_tok = v_c_key_tok)
         OR (v_primary = v_c_primary) THEN
        v_matched_client := v_c_item;
        v_match_count := v_match_count + 1;
      END IF;
    END LOOP;

    IF v_match_count > 1 THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;

    IF NOT v_in_base THEN
      -- Sonradan RPC / eşzamanlı sekme tarafından DB'ye eklenmiş kanıt: MUTLAKA KORU
      v_out := v_out || pg_catalog.jsonb_build_array(v_item);
      v_emitted_tokens := v_emitted_tokens || v_primary;
      IF v_id_tok IS NOT NULL THEN v_emitted_tokens := v_emitted_tokens || v_id_tok; END IF;
      IF v_key_tok IS NOT NULL THEN v_emitted_tokens := v_emitted_tokens || v_key_tok; END IF;
    ELSIF v_matched_client IS NOT NULL THEN
      -- Temel listede vardı ve kullanıcı korudu/düzenledi
      v_out := v_out || pg_catalog.jsonb_build_array(v_matched_client);
      v_c_primary := public.compute_evidence_identity(v_matched_client);
      v_emitted_tokens := v_emitted_tokens || v_c_primary;
      IF v_id_tok IS NOT NULL THEN v_emitted_tokens := v_emitted_tokens || v_id_tok; END IF;
      IF v_key_tok IS NOT NULL THEN v_emitted_tokens := v_emitted_tokens || v_key_tok; END IF;
    ELSE
      -- Temel listede vardı ve kullanıcı açıkça sildi -> OMIT (kör birleşim yok!)
      NULL;
    END IF;
  END LOOP;

  -- 2. Geçiş: Kullanıcının yeni eklediği (henüz DB'ye yazılmamış) kanıtları sona ekle
  FOR v_c_item IN
    SELECT value FROM pg_catalog.jsonb_array_elements(v_client_arr)
  LOOP
    v_c_primary := public.compute_evidence_identity(v_c_item);
    v_c_id_tok := NULLIF(pg_catalog.btrim(COALESCE(v_c_item->>'evidence_id', '')), '');
    IF v_c_id_tok IS NOT NULL THEN v_c_id_tok := 'id:' || v_c_id_tok; END IF;
    v_c_bucket := NULL;
    v_c_path := NULL;
    SELECT k.bucket, k.storage_path INTO v_c_bucket, v_c_path
    FROM public.extract_evidence_storage_key(v_c_item) AS k
    LIMIT 1;
    v_c_key_tok := CASE WHEN v_c_bucket IS NOT NULL THEN 'key:' || v_c_bucket || '/' || v_c_path ELSE NULL END;

    v_is_dup := (
      v_c_primary = ANY(v_emitted_tokens)
      OR (v_c_id_tok IS NOT NULL AND v_c_id_tok = ANY(v_emitted_tokens))
      OR (v_c_key_tok IS NOT NULL AND v_c_key_tok = ANY(v_emitted_tokens))
    );

    IF NOT v_is_dup THEN
      -- Eşzamanlı başka kullanıcı DB'den sildiyse (base'te vardı ama db'de yoktu), hortlatma
      v_in_base := (
        v_c_primary = ANY(v_base_set)
        OR (v_c_id_tok IS NOT NULL AND v_c_id_tok = ANY(v_base_set))
        OR (v_c_key_tok IS NOT NULL AND v_c_key_tok = ANY(v_base_set))
      );
      IF NOT v_in_base THEN
        v_out := v_out || pg_catalog.jsonb_build_array(v_c_item);
        v_emitted_tokens := v_emitted_tokens || v_c_primary;
        IF v_c_id_tok IS NOT NULL THEN v_emitted_tokens := v_emitted_tokens || v_c_id_tok; END IF;
        IF v_c_key_tok IS NOT NULL THEN v_emitted_tokens := v_emitted_tokens || v_c_key_tok; END IF;
      END IF;
    END IF;
  END LOOP;

  RETURN v_out;
END;
$$;

-- 3. Atomik ÖDR -> PUKÖ Kanıt Ekleme RPC'si
-- Kilit sırası: donemler (FOR SHARE) -> PUKÖ (ORDER BY id ASC FOR UPDATE) -> ÖDR (ORDER BY id ASC FOR UPDATE) -> dosya_yetkilendirmeleri
CREATE OR REPLACE FUNCTION public.attach_odr_evidence_to_puko(
  p_donem_id uuid,
  p_alt_olcut_id integer,
  p_puko_asamasi text,
  p_bucket text,
  p_storage_path text,
  p_proxy_url text,
  p_display_name text,
  p_original_name text,
  p_size_kb integer,
  p_size_bytes bigint,
  p_mime_type text,
  p_evidence_id text,
  p_user_id uuid,
  p_is_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_stage text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_puko_asamasi, '')));
  v_bucket text := pg_catalog.btrim(COALESCE(p_bucket, ''));
  v_storage_path text := pg_catalog.btrim(COALESCE(p_storage_path, ''));
  v_proxy_url text := pg_catalog.btrim(COALESCE(p_proxy_url, ''));
  v_display_name text := pg_catalog.btrim(COALESCE(p_display_name, ''));
  v_original_name text := pg_catalog.btrim(COALESCE(p_original_name, ''));
  v_evidence_id text := pg_catalog.btrim(COALESCE(p_evidence_id, ''));
  v_donem record;
  v_puko_row record;
  v_target_puko record;
  v_odr_row record;
  v_target_odr record;
  v_mapping record;
  v_elem jsonb;
  v_elem_bucket text;
  v_elem_path text;
  v_puko_arr jsonb;
  v_odr_arr jsonb;
  v_found_in_puko boolean := false;
  v_found_in_odr boolean := false;
  v_puko_ev_no integer := NULL;
  v_odr_ev_no integer := NULL;
  v_max_puko_no integer := 0;
  v_total_puko_count integer := 0;
  v_max_odr_no integer := 0;
  v_odr_count integer := 0;
  v_item_no_text text;
  v_new_puko_item jsonb;
  v_new_odr_item jsonb;
  v_odr_persisted boolean := false;
  v_odr_id uuid := NULL;
BEGIN
  IF p_donem_id IS NULL
     OR p_alt_olcut_id IS NULL
     OR v_stage NOT IN ('planlama', 'uygulama', 'kontrol', 'onlem')
     OR v_bucket NOT IN ('dokumanlar', 'kanit_dosyalari')
     OR v_storage_path = ''
     OR v_proxy_url = ''
     OR v_display_name = ''
     OR v_evidence_id = '' THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  SET LOCAL lock_timeout = '3000ms';
  -- Placeholder INSERT dâhil tüm PUKÖ/ÖDR yazımlarından önce tetikleyici bayrağını işlem-yerel olarak ayarla
  PERFORM pg_catalog.set_config('app.evidence_rename_tx', 'on', true);

  -- 3a. Dönem satırını FOR SHARE ile kilitle ve mühür/aktiflik durumunu doğrula
  SELECT id, is_active, is_sealed
  INTO v_donem
  FROM public.donemler
  WHERE id = p_donem_id
  FOR SHARE;

  IF v_donem.id IS NULL THEN
    RAISE EXCEPTION 'E_PERIOD_NOT_FOUND';
  END IF;
  IF COALESCE(v_donem.is_sealed, false) THEN
    RAISE EXCEPTION 'E_PERIOD_SEALED';
  END IF;
  IF NOT COALESCE(v_donem.is_active, false) AND NOT COALESCE(p_is_admin, false) THEN
    RAISE EXCEPTION 'E_PERIOD_INACTIVE';
  END IF;

  -- 3b. Hedef PUKÖ satırı yoksa UNIQUE (alt_olcut_id, puko_asamasi, donem_id) kısıtına dayanıklı biçimde oluştur
  INSERT INTO public.puko_degerlendirmeleri (
    alt_olcut_id,
    donem_id,
    puko_asamasi,
    aciklama,
    kanit_dosyalari,
    durum
  ) VALUES (
    p_alt_olcut_id,
    p_donem_id,
    v_stage,
    '',
    '[]'::jsonb,
    'Taslak'
  )
  ON CONFLICT (alt_olcut_id, puko_asamasi, donem_id) DO NOTHING;

  -- 3c. Ölçütün PUKÖ satırlarını sıralı kilitle
  FOR v_puko_row IN
    SELECT id, puko_asamasi, kanit_dosyalari, is_locked
    FROM public.puko_degerlendirmeleri
    WHERE alt_olcut_id = p_alt_olcut_id
      AND donem_id = p_donem_id
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    IF pg_catalog.lower(COALESCE(v_puko_row.puko_asamasi, '')) = v_stage THEN
      v_target_puko := v_puko_row;
    END IF;

    IF v_puko_row.kanit_dosyalari IS NOT NULL AND pg_catalog.jsonb_typeof(v_puko_row.kanit_dosyalari) = 'array' THEN
      v_total_puko_count := v_total_puko_count + pg_catalog.jsonb_array_length(v_puko_row.kanit_dosyalari);
      FOR v_elem IN
        SELECT value FROM pg_catalog.jsonb_array_elements(v_puko_row.kanit_dosyalari)
      LOOP
        v_item_no_text := pg_catalog.btrim(COALESCE(v_elem->>'evidence_no', v_elem->>'no', ''));
        IF v_item_no_text ~ '^[0-9]+$' AND v_item_no_text::integer > v_max_puko_no THEN
          v_max_puko_no := v_item_no_text::integer;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  IF v_target_puko.id IS NULL THEN
    RAISE EXCEPTION 'E_PUKO_NOT_FOUND';
  END IF;

  IF NOT COALESCE(p_is_admin, false) AND COALESCE(v_target_puko.is_locked, false) THEN
    RAISE EXCEPTION 'E_PUKO_LOCKED';
  END IF;

  -- 3d. ÖDR satırlarını sıralı kilitle
  FOR v_odr_row IN
    SELECT id, kanitlar, olusturulma_tarihi
    FROM public.ozdegerlendirme_raporlari
    WHERE alt_olcut_id = p_alt_olcut_id::text
      AND donem_id = p_donem_id::text
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    NULL;
  END LOOP;

  SELECT id, kanitlar, olusturulma_tarihi
  INTO v_target_odr
  FROM public.ozdegerlendirme_raporlari
  WHERE alt_olcut_id = p_alt_olcut_id::text
    AND donem_id = p_donem_id::text
  ORDER BY olusturulma_tarihi DESC NULLS LAST, id DESC
  LIMIT 1;

  -- 3e. Yetki satırını kilitle (varsa) ve ölçüt/dönem kapsamını doğrula
  SELECT id, alt_olcut_id, donem_id
  INTO v_mapping
  FROM public.dosya_yetkilendirmeleri
  WHERE bucket = v_bucket
    AND storage_path = v_storage_path
  FOR UPDATE;

  IF v_mapping.id IS NOT NULL AND (
    v_mapping.alt_olcut_id IS DISTINCT FROM p_alt_olcut_id
    OR v_mapping.donem_id IS DISTINCT FROM p_donem_id
  ) THEN
    RAISE EXCEPTION 'E_MAPPING_MISMATCH';
  END IF;

  -- 3f. Hedef PUKÖ kanit_dosyalari güncellemesi (idempotent tekilleştirme)
  v_puko_arr := CASE
    WHEN v_target_puko.kanit_dosyalari IS NOT NULL AND pg_catalog.jsonb_typeof(v_target_puko.kanit_dosyalari) = 'array'
      THEN v_target_puko.kanit_dosyalari
    ELSE '[]'::jsonb
  END;

  FOR v_elem IN
    SELECT value FROM pg_catalog.jsonb_array_elements(v_puko_arr)
  LOOP
    v_elem_bucket := NULL;
    v_elem_path := NULL;
    SELECT k.bucket, k.storage_path INTO v_elem_bucket, v_elem_path
    FROM public.extract_evidence_storage_key(v_elem) AS k
    LIMIT 1;

    IF (v_elem_bucket = v_bucket AND v_elem_path = v_storage_path)
       OR NULLIF(pg_catalog.btrim(COALESCE(v_elem->>'evidence_id', '')), '') = v_evidence_id THEN
      v_found_in_puko := true;
      v_item_no_text := pg_catalog.btrim(COALESCE(v_elem->>'evidence_no', v_elem->>'no', ''));
      IF v_item_no_text ~ '^[0-9]+$' THEN
        v_puko_ev_no := v_item_no_text::integer;
      END IF;
      EXIT;
    END IF;
  END LOOP;

  IF NOT v_found_in_puko THEN
    v_puko_ev_no := GREATEST(v_max_puko_no, v_total_puko_count) + 1;
    v_new_puko_item := pg_catalog.jsonb_build_object(
      'name', v_display_name,
      'url', v_proxy_url,
      'size', COALESCE(p_size_kb, 0),
      'storagePath', v_storage_path,
      'bucket', v_bucket,
      'evidence_id', v_evidence_id,
      'evidence_no', v_puko_ev_no
    );
    v_puko_arr := v_puko_arr || pg_catalog.jsonb_build_array(v_new_puko_item);

    UPDATE public.puko_degerlendirmeleri
    SET kanit_dosyalari = v_puko_arr
    WHERE id = v_target_puko.id;
  END IF;

  -- 3g. Mevcut ÖDR kaydı varsa yalnız kanitlar alanını güncelle (icerik, icerik_en, onay_durumu, red_nedeni korunur)
  IF v_target_odr.id IS NOT NULL THEN
    v_odr_persisted := true;
    v_odr_id := v_target_odr.id;
    v_odr_arr := CASE
      WHEN v_target_odr.kanitlar IS NOT NULL AND pg_catalog.jsonb_typeof(v_target_odr.kanitlar) = 'array'
        THEN v_target_odr.kanitlar
      ELSE '[]'::jsonb
    END;
    v_odr_count := pg_catalog.jsonb_array_length(v_odr_arr);

    FOR v_elem IN
      SELECT value FROM pg_catalog.jsonb_array_elements(v_odr_arr)
    LOOP
      v_item_no_text := pg_catalog.btrim(COALESCE(v_elem->>'no', v_elem->>'evidence_no', ''));
      IF v_item_no_text ~ '^[0-9]+$' AND v_item_no_text::integer > v_max_odr_no THEN
        v_max_odr_no := v_item_no_text::integer;
      END IF;

      v_elem_bucket := NULL;
      v_elem_path := NULL;
      SELECT k.bucket, k.storage_path INTO v_elem_bucket, v_elem_path
      FROM public.extract_evidence_storage_key(v_elem) AS k
      LIMIT 1;

      IF (v_elem_bucket = v_bucket AND v_elem_path = v_storage_path)
         OR NULLIF(pg_catalog.btrim(COALESCE(v_elem->>'evidence_id', '')), '') = v_evidence_id THEN
        v_found_in_odr := true;
        IF v_item_no_text ~ '^[0-9]+$' THEN
          v_odr_ev_no := v_item_no_text::integer;
        END IF;
      END IF;
    END LOOP;

    IF NOT v_found_in_odr THEN
      v_odr_ev_no := v_odr_count + 1;
      v_new_odr_item := pg_catalog.jsonb_build_object(
        'name', v_display_name,
        'url', v_proxy_url,
        'size', COALESCE(p_size_kb, 0),
        'storagePath', v_storage_path,
        'bucket', v_bucket,
        'evidence_id', v_evidence_id,
        'no', v_odr_ev_no,
        'evidence_no', v_odr_ev_no,
        'puko_asamasi', v_stage
      );
      v_odr_arr := v_odr_arr || pg_catalog.jsonb_build_array(v_new_odr_item);

      UPDATE public.ozdegerlendirme_raporlari
      SET kanitlar = v_odr_arr
      WHERE id = v_target_odr.id;
    END IF;
  END IF;

  -- 3h. dosya_yetkilendirmeleri kaydını yalnız bu RPC üzerinden atomik yaz
  INSERT INTO public.dosya_yetkilendirmeleri (
    bucket,
    storage_path,
    resource_type,
    resource_id,
    alt_olcut_id,
    puko_degerlendirme_id,
    ozdegerlendirme_raporu_id,
    donem_id,
    owner_id,
    original_url,
    metadata
  ) VALUES (
    v_bucket,
    v_storage_path,
    'puko',
    v_target_puko.id::text,
    p_alt_olcut_id,
    v_target_puko.id,
    v_odr_id,
    p_donem_id,
    p_user_id,
    v_proxy_url,
    pg_catalog.jsonb_build_object(
      'original_name', CASE WHEN v_original_name <> '' THEN v_original_name ELSE v_display_name END,
      'display_name', v_display_name,
      'evidence_id', v_evidence_id,
      'puko_asamasi', v_stage,
      'size_bytes', COALESCE(p_size_bytes, 0),
      'mime_type', COALESCE(p_mime_type, 'application/octet-stream')
    )
  )
  ON CONFLICT (bucket, storage_path) DO UPDATE SET
    resource_type = 'puko',
    resource_id = EXCLUDED.resource_id,
    puko_degerlendirme_id = EXCLUDED.puko_degerlendirme_id,
    ozdegerlendirme_raporu_id = COALESCE(EXCLUDED.ozdegerlendirme_raporu_id, public.dosya_yetkilendirmeleri.ozdegerlendirme_raporu_id),
    metadata = COALESCE(public.dosya_yetkilendirmeleri.metadata, '{}'::jsonb) || EXCLUDED.metadata;

  RETURN pg_catalog.jsonb_build_object(
    'puko_id', v_target_puko.id,
    'odr_id', v_odr_id,
    'odr_persisted', v_odr_persisted,
    'evidence_id', v_evidence_id,
    'puko_evidence_no', v_puko_ev_no,
    'odr_evidence_no', v_odr_ev_no,
    'puko_kanitlar', v_puko_arr,
    'odr_kanitlar', COALESCE(v_odr_arr, '[]'::jsonb)
  );
END;
$$;

-- 4. Güvenli 3 Yollu ÖDR Kaydetme RPC'si
-- save_mode: 'evidence_only' (yalnız kanitlar günceller) | 'full' (metinleri günceller, onay_durumu/red_nedeni değiştirmez)
CREATE OR REPLACE FUNCTION public.save_odr_with_evidence_merge(
  p_donem_id uuid,
  p_alt_olcut_id integer,
  p_client_kanitlar jsonb,
  p_base_identities jsonb,
  p_save_mode text,
  p_icerik text DEFAULT NULL,
  p_icerik_en text DEFAULT NULL,
  p_birim_anket text DEFAULT NULL,
  p_yonetici_anket text DEFAULT NULL,
  p_update_birim_anket boolean DEFAULT false,
  p_update_yonetici_anket boolean DEFAULT false,
  p_is_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_mode text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_save_mode, '')));
  v_donem record;
  v_odr_row record;
  v_target_odr record;
  v_merged_kanitlar jsonb;
  v_saved_row record;
  v_created boolean := false;
BEGIN
  IF p_donem_id IS NULL OR p_alt_olcut_id IS NULL OR v_mode NOT IN ('full', 'evidence_only') THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  SET LOCAL lock_timeout = '3000ms';

  SELECT id, is_active, is_sealed
  INTO v_donem
  FROM public.donemler
  WHERE id = p_donem_id
  FOR SHARE;

  IF v_donem.id IS NULL THEN
    RAISE EXCEPTION 'E_PERIOD_NOT_FOUND';
  END IF;
  IF COALESCE(v_donem.is_sealed, false) THEN
    RAISE EXCEPTION 'E_PERIOD_SEALED';
  END IF;
  IF NOT COALESCE(v_donem.is_active, false) AND NOT COALESCE(p_is_admin, false) THEN
    RAISE EXCEPTION 'E_PERIOD_INACTIVE';
  END IF;

  FOR v_odr_row IN
    SELECT id
    FROM public.ozdegerlendirme_raporlari
    WHERE alt_olcut_id = p_alt_olcut_id::text
      AND donem_id = p_donem_id::text
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    NULL;
  END LOOP;

  SELECT *
  INTO v_target_odr
  FROM public.ozdegerlendirme_raporlari
  WHERE alt_olcut_id = p_alt_olcut_id::text
    AND donem_id = p_donem_id::text
  ORDER BY olusturulma_tarihi DESC NULLS LAST, id DESC
  LIMIT 1;

  IF v_target_odr.id IS NOT NULL THEN
    v_merged_kanitlar := public.merge_evidence_arrays_3way(
      v_target_odr.kanitlar,
      p_client_kanitlar,
      p_base_identities
    );

    IF v_mode = 'evidence_only' THEN
      UPDATE public.ozdegerlendirme_raporlari
      SET kanitlar = v_merged_kanitlar
      WHERE id = v_target_odr.id
      RETURNING * INTO v_saved_row;
    ELSE
      UPDATE public.ozdegerlendirme_raporlari
      SET
        icerik = COALESCE(p_icerik, v_target_odr.icerik, ''),
        icerik_en = COALESCE(p_icerik_en, v_target_odr.icerik_en, ''),
        kanitlar = v_merged_kanitlar,
        birim_anket_degerlendirmesi = CASE
          WHEN COALESCE(p_update_birim_anket, false) THEN p_birim_anket
          ELSE v_target_odr.birim_anket_degerlendirmesi
        END,
        yonetici_anket_analizi = CASE
          WHEN COALESCE(p_update_yonetici_anket, false) THEN p_yonetici_anket
          ELSE v_target_odr.yonetici_anket_analizi
        END
      WHERE id = v_target_odr.id
      RETURNING * INTO v_saved_row;
    END IF;
  ELSE
    IF v_mode = 'evidence_only' THEN
      RAISE EXCEPTION 'E_ODR_NOT_FOUND';
    END IF;

    IF p_base_identities IS NULL
       OR pg_catalog.jsonb_typeof(p_base_identities) <> 'array'
       OR pg_catalog.jsonb_array_length(p_base_identities) > 0 THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;

    v_merged_kanitlar := public.merge_evidence_arrays_3way(
      '[]'::jsonb,
      p_client_kanitlar,
      '[]'::jsonb
    );

    INSERT INTO public.ozdegerlendirme_raporlari (
      alt_olcut_id,
      donem_id,
      icerik,
      icerik_en,
      kanitlar,
      onay_durumu,
      red_nedeni,
      birim_anket_degerlendirmesi,
      yonetici_anket_analizi
    ) VALUES (
      p_alt_olcut_id::text,
      p_donem_id::text,
      COALESCE(p_icerik, ''),
      COALESCE(p_icerik_en, ''),
      v_merged_kanitlar,
      'bekliyor',
      NULL,
      CASE WHEN COALESCE(p_update_birim_anket, false) THEN p_birim_anket ELSE NULL END,
      CASE WHEN COALESCE(p_update_yonetici_anket, false) THEN p_yonetici_anket ELSE NULL END
    )
    RETURNING * INTO v_saved_row;

    v_created := true;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_saved_row.id,
    'created', v_created,
    'save_mode', v_mode,
    'data', pg_catalog.to_jsonb(v_saved_row)
  );
END;
$$;

-- 5. Güvenli 3 Yollu PUKÖ Kaydetme RPC'si
-- save_mode: 'evidence_only' (yalnız kanit_dosyalari günceller) | 'full' (metinleri günceller, durum/red_nedeni değiştirmez)
CREATE OR REPLACE FUNCTION public.save_puko_with_evidence_merge(
  p_donem_id uuid,
  p_alt_olcut_id integer,
  p_puko_asamasi text,
  p_client_kanitlar jsonb,
  p_base_identities jsonb,
  p_save_mode text,
  p_aciklama text DEFAULT NULL,
  p_risk_analizi text DEFAULT NULL,
  p_update_risk_analizi boolean DEFAULT false,
  p_ust_birim_onerileri jsonb DEFAULT NULL,
  p_update_ust_birim boolean DEFAULT false,
  p_user_id uuid DEFAULT NULL,
  p_is_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_stage text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_puko_asamasi, '')));
  v_mode text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_save_mode, '')));
  v_donem record;
  v_puko_row record;
  v_target_puko record;
  v_merged_kanitlar jsonb;
  v_saved_row record;
  v_created boolean := false;
BEGIN
  IF p_donem_id IS NULL
     OR p_alt_olcut_id IS NULL
     OR v_stage NOT IN ('planlama', 'uygulama', 'kontrol', 'onlem', 'olgunluk')
     OR v_mode NOT IN ('full', 'evidence_only') THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  SET LOCAL lock_timeout = '3000ms';

  SELECT id, is_active, is_sealed
  INTO v_donem
  FROM public.donemler
  WHERE id = p_donem_id
  FOR SHARE;

  IF v_donem.id IS NULL THEN
    RAISE EXCEPTION 'E_PERIOD_NOT_FOUND';
  END IF;
  IF COALESCE(v_donem.is_sealed, false) THEN
    RAISE EXCEPTION 'E_PERIOD_SEALED';
  END IF;
  IF NOT COALESCE(v_donem.is_active, false) AND NOT COALESCE(p_is_admin, false) THEN
    RAISE EXCEPTION 'E_PERIOD_INACTIVE';
  END IF;

  FOR v_puko_row IN
    SELECT *
    FROM public.puko_degerlendirmeleri
    WHERE alt_olcut_id = p_alt_olcut_id
      AND donem_id = p_donem_id
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    IF pg_catalog.lower(COALESCE(v_puko_row.puko_asamasi, '')) = v_stage THEN
      v_target_puko := v_puko_row;
    END IF;
  END LOOP;

  IF v_target_puko.id IS NOT NULL THEN
    IF NOT COALESCE(p_is_admin, false) AND COALESCE(v_target_puko.is_locked, false) THEN
      RAISE EXCEPTION 'E_PUKO_LOCKED';
    END IF;

    v_merged_kanitlar := public.merge_evidence_arrays_3way(
      v_target_puko.kanit_dosyalari,
      p_client_kanitlar,
      p_base_identities
    );

    IF v_mode = 'evidence_only' THEN
      UPDATE public.puko_degerlendirmeleri
      SET kanit_dosyalari = v_merged_kanitlar
      WHERE id = v_target_puko.id
      RETURNING * INTO v_saved_row;
    ELSE
      UPDATE public.puko_degerlendirmeleri
      SET
        aciklama = COALESCE(p_aciklama, v_target_puko.aciklama, ''),
        kanit_dosyalari = v_merged_kanitlar,
        risk_analizi = CASE
          WHEN COALESCE(p_update_risk_analizi, false) THEN p_risk_analizi
          ELSE v_target_puko.risk_analizi
        END,
        ust_birim_onerileri = CASE
          WHEN COALESCE(p_update_ust_birim, false) THEN p_ust_birim_onerileri
          ELSE v_target_puko.ust_birim_onerileri
        END
      WHERE id = v_target_puko.id
      RETURNING * INTO v_saved_row;
    END IF;
  ELSE
    IF v_mode = 'evidence_only' THEN
      RAISE EXCEPTION 'E_PUKO_NOT_FOUND';
    END IF;

    IF p_base_identities IS NULL
       OR pg_catalog.jsonb_typeof(p_base_identities) <> 'array'
       OR pg_catalog.jsonb_array_length(p_base_identities) > 0 THEN
      RAISE EXCEPTION 'E_EVIDENCE_CONFLICT';
    END IF;

    v_merged_kanitlar := public.merge_evidence_arrays_3way(
      '[]'::jsonb,
      p_client_kanitlar,
      '[]'::jsonb
    );

    INSERT INTO public.puko_degerlendirmeleri (
      alt_olcut_id,
      donem_id,
      puko_asamasi,
      aciklama,
      risk_analizi,
      ust_birim_onerileri,
      kanit_dosyalari,
      user_id,
      durum
    ) VALUES (
      p_alt_olcut_id,
      p_donem_id,
      v_stage,
      COALESCE(p_aciklama, ''),
      CASE WHEN COALESCE(p_update_risk_analizi, false) THEN p_risk_analizi ELSE NULL END,
      CASE WHEN COALESCE(p_update_ust_birim, false) THEN p_ust_birim_onerileri ELSE NULL END,
      v_merged_kanitlar,
      p_user_id,
      'Taslak'
    )
    ON CONFLICT (alt_olcut_id, puko_asamasi, donem_id) DO NOTHING
    RETURNING * INTO v_saved_row;

    -- Eşzamanlı insert olduysa kilitli satırı okuyup 3 yollu birleştirme uygula
    IF v_saved_row.id IS NULL THEN
      SELECT *
      INTO v_target_puko
      FROM public.puko_degerlendirmeleri
      WHERE alt_olcut_id = p_alt_olcut_id
        AND donem_id = p_donem_id
        AND pg_catalog.lower(COALESCE(puko_asamasi, '')) = v_stage
      FOR UPDATE;

      IF NOT COALESCE(p_is_admin, false) AND COALESCE(v_target_puko.is_locked, false) THEN
        RAISE EXCEPTION 'E_PUKO_LOCKED';
      END IF;

      v_merged_kanitlar := public.merge_evidence_arrays_3way(
        v_target_puko.kanit_dosyalari,
        p_client_kanitlar,
        p_base_identities
      );

      UPDATE public.puko_degerlendirmeleri
      SET
        aciklama = COALESCE(p_aciklama, v_target_puko.aciklama, ''),
        kanit_dosyalari = v_merged_kanitlar,
        risk_analizi = CASE
          WHEN COALESCE(p_update_risk_analizi, false) THEN p_risk_analizi
          ELSE v_target_puko.risk_analizi
        END,
        ust_birim_onerileri = CASE
          WHEN COALESCE(p_update_ust_birim, false) THEN p_ust_birim_onerileri
          ELSE v_target_puko.ust_birim_onerileri
        END
      WHERE id = v_target_puko.id
      RETURNING * INTO v_saved_row;
    ELSE
      v_created := true;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_saved_row.id,
    'created', v_created,
    'save_mode', v_mode,
    'data', pg_catalog.to_jsonb(v_saved_row)
  );
END;
$$;

-- 6. Fonksiyon izin kısıtları (yalnızca service_role RPC çağırabilir)
REVOKE ALL ON FUNCTION public.compute_evidence_identity(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.merge_evidence_arrays_3way(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attach_odr_evidence_to_puko(uuid, integer, text, text, text, text, text, text, integer, bigint, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_odr_with_evidence_merge(uuid, integer, jsonb, jsonb, text, text, text, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_puko_with_evidence_merge(uuid, integer, text, jsonb, jsonb, text, text, text, boolean, jsonb, boolean, uuid, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.attach_odr_evidence_to_puko(uuid, integer, text, text, text, text, text, text, integer, bigint, text, text, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_odr_with_evidence_merge(uuid, integer, jsonb, jsonb, text, text, text, text, text, boolean, boolean, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_puko_with_evidence_merge(uuid, integer, text, jsonb, jsonb, text, text, text, boolean, jsonb, boolean, uuid, boolean) TO service_role;
