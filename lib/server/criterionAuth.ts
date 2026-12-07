import { createServerClient } from '@supabase/ssr';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { isCoordinatorForCriterion } from '@/lib/odrKanitSync';

export interface CriterionWriteAuthSuccess {
  ok: true;
  userId: string;
  isAdmin: boolean;
  supabaseAdmin: SupabaseClient;
  period: { id: string; is_active: boolean; is_sealed?: boolean | null };
}

export interface CriterionWriteAuthError {
  ok: false;
  status: number;
  error: string;
}

export async function authorizeCriterionWrite(params: {
  donemId: string;
  altOlcutId: number;
}): Promise<CriterionWriteAuthSuccess | CriterionWriteAuthError> {
  const { donemId, altOlcutId } = params;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey) {
    return { ok: false, status: 500, error: 'Sunucu Supabase yapılandırması eksik.' };
  }

  const cookieStore = await cookies();
  const supabaseAuth = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll() {},
    },
  });

  const {
    data: { user },
  } = await supabaseAuth.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: 'Yetkisiz erişim. Lütfen giriş yapınız.' };
  }

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

  const { data: period, error: periodError } = await supabaseAdmin
    .from('donemler')
    .select('id, is_active, is_sealed')
    .eq('id', donemId)
    .maybeSingle();

  if (periodError || !period) {
    return { ok: false, status: 400, error: 'Geçerli bir dönem bulunamadı.' };
  }

  const { data: profile } = await supabaseAdmin
    .from('profiller')
    .select('rol')
    .eq('id', user.id)
    .maybeSingle();

  const userRole = (profile?.rol ?? '').toLowerCase();
  const isAdmin =
    userRole.includes('yönetici') || userRole.includes('yonetici') || userRole.includes('admin');
  const isObserver = userRole.includes('gözlemci') || userRole.includes('gozlemci');

  if (isObserver) {
    return { ok: false, status: 403, error: 'Gözlemci rolü kayıt değişikliği yapamaz.' };
  }
  if (period.is_sealed) {
    return { ok: false, status: 403, error: 'Mühürlenmiş dönemlerde kayıt güncellenemez.' };
  }
  if (!isAdmin && !period.is_active) {
    return { ok: false, status: 403, error: 'Kapalı dönemlerde kayıt güncellenemez.' };
  }

  let isAuthorized = isAdmin;
  if (!isAuthorized) {
    const { count: assignmentCount } = await supabaseAdmin
      .from('kullanici_olcut_atamalari')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('alt_olcut_id', altOlcutId)
      .eq('donem_id', donemId);

    if ((assignmentCount || 0) > 0) {
      isAuthorized = true;
    } else {
      const { data: altOlcut } = await supabaseAdmin
        .from('alt_olcutler')
        .select('kod')
        .eq('id', altOlcutId)
        .maybeSingle();

      if (altOlcut?.kod) {
        const { data: coordData } = await supabaseAdmin
          .from('baslik_koordinatorleri')
          .select('baslik')
          .eq('kullanici_id', user.id);

        isAuthorized = isCoordinatorForCriterion(coordData, altOlcut.kod);
      }
    }
  }

  if (!isAuthorized) {
    return { ok: false, status: 403, error: 'Bu ölçüt için kaydetme yetkiniz bulunmamaktadır.' };
  }

  return {
    ok: true,
    userId: user.id,
    isAdmin,
    supabaseAdmin,
    period,
  };
}

export interface ApprovalAuthSuccess {
  ok: true;
  userId: string;
  isAdmin: boolean;
  supabaseAdmin: SupabaseClient;
  altOlcut: { id: number; kod: string; olcut_adi?: string | null };
  period: { id: string; is_active: boolean; is_sealed?: boolean | null };
}

export interface AuthenticatedAdminContextSuccess {
  ok: true;
  userId: string;
  supabaseAdmin: SupabaseClient;
}

/**
 * Authenticates the caller via session cookies before any DB lookup and returns an admin client.
 */
export async function getAuthenticatedAdminContext(): Promise<
  AuthenticatedAdminContextSuccess | CriterionWriteAuthError
> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey) {
    return { ok: false, status: 500, error: 'Sunucu Supabase yapılandırması eksik.' };
  }

  const cookieStore = await cookies();
  const supabaseAuth = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll() {},
    },
  });

  const {
    data: { user },
  } = await supabaseAuth.auth.getUser();

  if (!user) {
    return { ok: false, status: 401, error: 'Yetkisiz erişim. Oturum bulunamadı.' };
  }

  return {
    ok: true,
    userId: user.id,
    supabaseAdmin: createClient(supabaseUrl, supabaseServiceKey),
  };
}

/**
 * Authorizes an Admin or heading coordinator (`baslik_koordinatorleri`) to approve/reject
 * an ÖDR/PUKÖ criterion on an active, unsealed period.
 */
export async function authorizeCriterionApproval(params: {
  donemId: string;
  altOlcutId: number;
  authContext?: { userId: string; supabaseAdmin: SupabaseClient };
}): Promise<ApprovalAuthSuccess | CriterionWriteAuthError> {
  const { donemId, altOlcutId, authContext } = params;
  let userId = authContext?.userId;
  let supabaseAdmin = authContext?.supabaseAdmin;

  if (!userId || !supabaseAdmin) {
    const authCtx = await getAuthenticatedAdminContext();
    if (!authCtx.ok) return authCtx;
    userId = authCtx.userId;
    supabaseAdmin = authCtx.supabaseAdmin;
  }

  const { data: period, error: periodError } = await supabaseAdmin
    .from('donemler')
    .select('id, is_active, is_sealed')
    .eq('id', donemId)
    .maybeSingle();

  if (periodError || !period) {
    return { ok: false, status: 400, error: 'Belirtilen dönem bulunamadı.' };
  }
  if (period.is_sealed) {
    return { ok: false, status: 400, error: 'Mühürlenmiş dönemlerde onay/ret işlemi yapılamaz.' };
  }
  if (!period.is_active) {
    return {
      ok: false,
      status: 400,
      error: 'Yalnızca aktif döneme ait raporlar üzerinde işlem yapılabilir.',
    };
  }

  const [{ data: profile }, { data: altOlcut }] = await Promise.all([
    supabaseAdmin.from('profiller').select('rol').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('alt_olcutler').select('id, kod, olcut_adi').eq('id', altOlcutId).maybeSingle(),
  ]);

  if (!altOlcut) {
    return { ok: false, status: 404, error: 'Belirtilen alt ölçüt bulunamadı.' };
  }

  const userRole = (profile?.rol ?? '').toLowerCase();
  const isAdmin =
    userRole.includes('yönetici') || userRole.includes('yonetici') || userRole.includes('admin');

  let isAuthorized = isAdmin;
  if (!isAuthorized && altOlcut.kod) {
    const { data: coordAssignments } = await supabaseAdmin
      .from('baslik_koordinatorleri')
      .select('baslik')
      .eq('kullanici_id', userId);

    isAuthorized = isCoordinatorForCriterion(coordAssignments, altOlcut.kod);
  }

  if (!isAuthorized) {
    return { ok: false, status: 403, error: 'Bu ölçüt üzerinde onay/ret yetkiniz bulunmamaktadır.' };
  }

  return {
    ok: true,
    userId,
    isAdmin,
    supabaseAdmin,
    altOlcut,
    period,
  };
}
