-- Atomik ÖDR/PUKÖ içerik değişikliğinde onay sıfırlama ve atomik onay/ret RPC'si
-- Kanonik kilit sırası (tüm RPC'lerde aynıdır):
--   1. public.donemler (FOR SHARE)
--   2. public.puko_degerlendirmeleri (ORDER BY id ASC FOR UPDATE)
--   3. public.ozdegerlendirme_raporlari (ORDER BY id ASC FOR UPDATE)

-- 1. Güvenli 3 Yollu ÖDR Kaydetme RPC'si
-- save_mode:
--   'evidence_only': yalnız kanitlar güncellenir; onay_durumu, red_nedeni ve PUKÖ satırları korunur.
--   'full': yalnız kilitli satır üzerinde gerçek metin/anket değişikliği varsa ÖDR onay_durumu='bekliyor',
--           red_nedeni=NULL yapılır ve aynı (alt_olcut_id, donem_id) PUKÖ satırları 'Beklemede'ye çekilir.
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
  v_puko_row record;
  v_odr_row record;
  v_target_odr public.ozdegerlendirme_raporlari%ROWTYPE;
  v_merged_kanitlar jsonb;
  v_saved_row public.ozdegerlendirme_raporlari%ROWTYPE;
  v_created boolean := false;
  v_content_changed boolean := false;
  v_next_icerik text;
  v_next_icerik_en text;
  v_next_birim_anket text;
  v_next_yonetici_anket text;
BEGIN
  IF p_donem_id IS NULL OR p_alt_olcut_id IS NULL OR v_mode NOT IN ('full', 'evidence_only') THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  SET LOCAL lock_timeout = '3000ms';

  -- 1. Dönem kilidi ve doğrulaması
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

  -- 2. 'full' modda kanonik kilit sırası gereği önce ilgili ölçüt/dönemin PUKÖ satırları kilitlenir
  IF v_mode = 'full' THEN
    FOR v_puko_row IN
      SELECT id
      FROM public.puko_degerlendirmeleri
      WHERE alt_olcut_id = p_alt_olcut_id
        AND donem_id = p_donem_id
      ORDER BY id ASC
      FOR UPDATE
    LOOP
      NULL;
    END LOOP;
  END IF;

  -- 3. ÖDR satırları kilitlenir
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
      v_next_icerik := COALESCE(p_icerik, v_target_odr.icerik, '');
      v_next_icerik_en := COALESCE(p_icerik_en, v_target_odr.icerik_en, '');
      v_next_birim_anket := CASE
        WHEN COALESCE(p_update_birim_anket, false) THEN p_birim_anket
        ELSE v_target_odr.birim_anket_degerlendirmesi
      END;
      v_next_yonetici_anket := CASE
        WHEN COALESCE(p_update_yonetici_anket, false) THEN p_yonetici_anket
        ELSE v_target_odr.yonetici_anket_analizi
      END;

      v_content_changed :=
        (v_next_icerik IS DISTINCT FROM COALESCE(v_target_odr.icerik, ''))
        OR (v_next_icerik_en IS DISTINCT FROM COALESCE(v_target_odr.icerik_en, ''))
        OR (COALESCE(p_update_birim_anket, false) AND (v_next_birim_anket IS DISTINCT FROM v_target_odr.birim_anket_degerlendirmesi))
        OR (COALESCE(p_update_yonetici_anket, false) AND (v_next_yonetici_anket IS DISTINCT FROM v_target_odr.yonetici_anket_analizi));

      UPDATE public.ozdegerlendirme_raporlari
      SET
        icerik = v_next_icerik,
        icerik_en = v_next_icerik_en,
        kanitlar = v_merged_kanitlar,
        birim_anket_degerlendirmesi = v_next_birim_anket,
        yonetici_anket_analizi = v_next_yonetici_anket,
        onay_durumu = CASE
          WHEN v_content_changed THEN 'bekliyor'
          ELSE v_target_odr.onay_durumu
        END,
        red_nedeni = CASE
          WHEN v_content_changed THEN NULL
          ELSE v_target_odr.red_nedeni
        END
      WHERE id = v_target_odr.id
      RETURNING * INTO v_saved_row;

      -- Yalnızca gerçek içerik değişikliğinde ilgili ölçüt + dönemdeki mevcut PUKÖ aşamalarını Beklemede yap
      IF v_content_changed THEN
        UPDATE public.puko_degerlendirmeleri
        SET
          durum = 'Beklemede',
          red_nedeni = NULL
        WHERE alt_olcut_id = p_alt_olcut_id
          AND donem_id = p_donem_id;
      END IF;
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
    v_content_changed := true;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_saved_row.id,
    'created', v_created,
    'save_mode', v_mode,
    'content_changed', v_content_changed,
    'data', pg_catalog.to_jsonb(v_saved_row)
  );
END;
$$;

-- 2. Güvenli 3 Yollu PUKÖ Kaydetme RPC'si
-- Yeni kayıtlar 'Taslak' kalır; mevcut kayıtta yalnız gerçek metin/risk/öneri değişikliğinde durum='Beklemede', red_nedeni=NULL olur.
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
  v_puko_row public.puko_degerlendirmeleri%ROWTYPE;
  v_target_puko public.puko_degerlendirmeleri%ROWTYPE;
  v_merged_kanitlar jsonb;
  v_saved_row public.puko_degerlendirmeleri%ROWTYPE;
  v_created boolean := false;
  v_content_changed boolean := false;
  v_next_aciklama text;
  v_next_risk_analizi text;
  v_next_ust_birim jsonb;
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

  IF v_target_puko.id IS NULL THEN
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

    IF v_saved_row.id IS NOT NULL THEN
      v_created := true;
      v_content_changed := true;
    ELSE
      -- Eşzamanlı insert olduysa kilitli satırı oku ve ortak güncelleme yoluna düş
      SELECT *
      INTO v_target_puko
      FROM public.puko_degerlendirmeleri
      WHERE alt_olcut_id = p_alt_olcut_id
        AND donem_id = p_donem_id
        AND pg_catalog.lower(COALESCE(puko_asamasi, '')) = v_stage
      FOR UPDATE;

      IF v_target_puko.id IS NULL THEN
        RAISE EXCEPTION 'E_PUKO_NOT_FOUND';
      END IF;
    END IF;
  END IF;

  IF NOT v_created THEN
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
      v_next_aciklama := COALESCE(p_aciklama, v_target_puko.aciklama, '');
      v_next_risk_analizi := CASE
        WHEN COALESCE(p_update_risk_analizi, false) THEN p_risk_analizi
        ELSE v_target_puko.risk_analizi
      END;
      v_next_ust_birim := CASE
        WHEN COALESCE(p_update_ust_birim, false) THEN p_ust_birim_onerileri
        ELSE v_target_puko.ust_birim_onerileri
      END;

      v_content_changed :=
        (v_next_aciklama IS DISTINCT FROM COALESCE(v_target_puko.aciklama, ''))
        OR (COALESCE(p_update_risk_analizi, false) AND (v_next_risk_analizi IS DISTINCT FROM v_target_puko.risk_analizi))
        OR (COALESCE(p_update_ust_birim, false) AND (v_next_ust_birim IS DISTINCT FROM v_target_puko.ust_birim_onerileri));

      UPDATE public.puko_degerlendirmeleri
      SET
        aciklama = v_next_aciklama,
        kanit_dosyalari = v_merged_kanitlar,
        risk_analizi = v_next_risk_analizi,
        ust_birim_onerileri = v_next_ust_birim,
        durum = CASE
          WHEN v_content_changed THEN 'Beklemede'
          ELSE v_target_puko.durum
        END,
        red_nedeni = CASE
          WHEN v_content_changed THEN NULL
          ELSE v_target_puko.red_nedeni
        END
      WHERE id = v_target_puko.id
      RETURNING * INTO v_saved_row;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_saved_row.id,
    'created', v_created,
    'save_mode', v_mode,
    'content_changed', v_content_changed,
    'data', pg_catalog.to_jsonb(v_saved_row)
  );
END;
$$;

-- 3. Atomik Onay / Ret RPC'si
-- Kanonik kilit sırası: donemler (FOR SHARE) -> puko_degerlendirmeleri (FOR UPDATE) -> ozdegerlendirme_raporlari (FOR UPDATE)
CREATE OR REPLACE FUNCTION public.set_odr_and_puko_approval_status(
  p_donem_id uuid,
  p_alt_olcut_id integer,
  p_decision text,
  p_rapor_id uuid DEFAULT NULL,
  p_red_nedeni text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_decision text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_decision, '')));
  v_trimmed_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_red_nedeni, '')), '');
  v_donem record;
  v_puko_row record;
  v_odr_row record;
  v_target_odr public.ozdegerlendirme_raporlari%ROWTYPE;
  v_saved_odr public.ozdegerlendirme_raporlari%ROWTYPE;
  v_target_odr_status text;
  v_target_puko_status text;
  v_target_reason text;
  v_puko_mismatch_count integer := 0;
  v_odr_matches boolean := false;
  v_updated_puko_count integer := 0;
BEGIN
  IF p_donem_id IS NULL
     OR p_alt_olcut_id IS NULL
     OR v_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  IF v_decision = 'reject' AND (p_rapor_id IS NULL OR v_trimmed_reason IS NULL) THEN
    RAISE EXCEPTION 'E_INVALID_INPUT';
  END IF;

  IF v_decision = 'approve' THEN
    v_target_odr_status := 'onaylandi';
    v_target_puko_status := 'Onaylandı';
    v_target_reason := NULL;
  ELSE
    v_target_odr_status := 'reddedildi';
    v_target_puko_status := 'Reddedildi';
    v_target_reason := v_trimmed_reason;
  END IF;

  SET LOCAL lock_timeout = '3000ms';

  -- 1. Dönem kilidi ve TOCTOU kapatma (onay/ret yalnızca aktif ve mühürsüz dönemde yapılabilir)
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
  IF NOT COALESCE(v_donem.is_active, false) THEN
    RAISE EXCEPTION 'E_PERIOD_INACTIVE';
  END IF;

  -- 2. PUKÖ satırlarını sıralı kilitle ve hedef durumla uyumsuz satırları say
  FOR v_puko_row IN
    SELECT id, durum, red_nedeni
    FROM public.puko_degerlendirmeleri
    WHERE alt_olcut_id = p_alt_olcut_id
      AND donem_id = p_donem_id
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    IF v_puko_row.durum IS DISTINCT FROM v_target_puko_status
       OR v_puko_row.red_nedeni IS DISTINCT FROM v_target_reason THEN
      v_puko_mismatch_count := v_puko_mismatch_count + 1;
    END IF;
  END LOOP;

  -- 3. ÖDR satırlarını sıralı kilitle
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

  IF p_rapor_id IS NOT NULL THEN
    SELECT *
    INTO v_target_odr
    FROM public.ozdegerlendirme_raporlari
    WHERE id = p_rapor_id
      AND alt_olcut_id = p_alt_olcut_id::text
      AND donem_id = p_donem_id::text
    LIMIT 1;

    IF v_target_odr.id IS NULL THEN
      IF EXISTS (
        SELECT 1
        FROM public.ozdegerlendirme_raporlari
        WHERE id = p_rapor_id
      ) THEN
        RAISE EXCEPTION 'E_ODR_SCOPE_MISMATCH';
      END IF;
      RAISE EXCEPTION 'E_ODR_NOT_FOUND';
    END IF;
  ELSE
    SELECT *
    INTO v_target_odr
    FROM public.ozdegerlendirme_raporlari
    WHERE alt_olcut_id = p_alt_olcut_id::text
      AND donem_id = p_donem_id::text
    ORDER BY olusturulma_tarihi DESC NULLS LAST, id DESC
    LIMIT 1;
  END IF;

  -- 4. Yinelenen (idempotent) çağrı kontrolü: tüm satırlar zaten hedef durumdaysa yazım yapma
  v_odr_matches :=
    (v_target_odr.id IS NULL)
    OR (
      v_target_odr.onay_durumu IS NOT DISTINCT FROM v_target_odr_status
      AND v_target_odr.red_nedeni IS NOT DISTINCT FROM v_target_reason
    );

  IF v_odr_matches AND v_puko_mismatch_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'id', v_target_odr.id,
      'alt_olcut_id', p_alt_olcut_id,
      'donem_id', p_donem_id,
      'decision', v_decision,
      'duplicate', true,
      'odr', CASE WHEN v_target_odr.id IS NOT NULL THEN pg_catalog.to_jsonb(v_target_odr) ELSE NULL END,
      'updated_puko_count', 0
    );
  END IF;

  -- 5. ÖDR ve tüm kapsam PUKÖ satırlarını tek atomik işlemde güncelle
  IF v_target_odr.id IS NOT NULL THEN
    UPDATE public.ozdegerlendirme_raporlari
    SET
      onay_durumu = v_target_odr_status,
      red_nedeni = v_target_reason
    WHERE id = v_target_odr.id
    RETURNING * INTO v_saved_odr;
  END IF;

  UPDATE public.puko_degerlendirmeleri
  SET
    durum = v_target_puko_status,
    red_nedeni = v_target_reason
  WHERE alt_olcut_id = p_alt_olcut_id
    AND donem_id = p_donem_id;

  GET DIAGNOSTICS v_updated_puko_count = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_saved_odr.id,
    'alt_olcut_id', p_alt_olcut_id,
    'donem_id', p_donem_id,
    'decision', v_decision,
    'duplicate', false,
    'odr', CASE WHEN v_saved_odr.id IS NOT NULL THEN pg_catalog.to_jsonb(v_saved_odr) ELSE NULL END,
    'updated_puko_count', v_updated_puko_count
  );
END;
$$;

-- 4. Fonksiyon izin kısıtları (yalnızca service_role RPC çağırabilir)
REVOKE ALL ON FUNCTION public.save_odr_with_evidence_merge(uuid, integer, jsonb, jsonb, text, text, text, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_puko_with_evidence_merge(uuid, integer, text, jsonb, jsonb, text, text, text, boolean, jsonb, boolean, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_odr_and_puko_approval_status(uuid, integer, text, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.save_odr_with_evidence_merge(uuid, integer, jsonb, jsonb, text, text, text, text, text, boolean, boolean, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_puko_with_evidence_merge(uuid, integer, text, jsonb, jsonb, text, text, text, boolean, jsonb, boolean, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_odr_and_puko_approval_status(uuid, integer, text, uuid, text) TO service_role;
