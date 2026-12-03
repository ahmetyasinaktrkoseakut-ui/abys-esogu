import { SupabaseClient } from '@supabase/supabase-js';

export type LogType = 'INSERT' | 'UPDATE' | 'DELETE' | 'SEAL' | 'STRES_ISTISNA';

interface LogParams {
  supabase: SupabaseClient<any, any, any>;
  userId?: string;
  islemTipi: LogType;
  tabloAdi: string;
  kayitId?: string;
  eskiVeri?: any;
  yeniVeri?: any;
}

export async function logSystemAction({
  supabase,
  userId,
  islemTipi,
  tabloAdi,
  kayitId,
  eskiVeri,
  yeniVeri,
}: LogParams & { detay?: string }) {
  try {
    let finalUserId = userId;
    
    if (!finalUserId) {
      const { data: { user } } = await supabase.auth.getUser();
      finalUserId = user?.id;
    }

    if (!finalUserId) {
      console.warn("LogSystemAction: No user found, skipping log.");
      return;
    }

    const payload = {
      user_id: finalUserId,
      islem_tipi: islemTipi,
      tablo_adi: tabloAdi,
      kayit_id: kayitId,
      eski_veri: eskiVeri,
      yeni_veri: yeniVeri,
    };

    const { error } = await supabase.from('system_islem_loglari').insert(payload);

    if (error) {
      console.error('Audit Log Error:', error.message);
    }
  } catch (err) {
    console.error('Audit Log Fatal Error:', err);
  }
}

// Keep old logAction for backward compatibility
export const logAction = logSystemAction;
