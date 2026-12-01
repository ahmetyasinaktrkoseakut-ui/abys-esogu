'use client';

import { useState } from 'react';
import { FilePenLine, Loader2, X, Lock, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import toast from 'react-hot-toast';
import {
  CanonicalEvidenceTarget,
  extractLockedExtension,
  matchResyncedDisplayName,
  resolveItemStorageTarget,
  sanitizeEvidenceDisplayName,
} from '@/lib/kanitAdlandirma';

interface KanitAdlandirModalProps {
  isOpen: boolean;
  onClose: () => void;
  donemId: string;
  altOlcutId: number | string;
  evidenceItem: any;
  onRenamed: (result: { storageKey: string; newName: string; driveStatus?: string }) => void;
}

export default function KanitAdlandirModal({
  isOpen,
  onClose,
  donemId,
  altOlcutId,
  evidenceItem,
  onRenamed,
}: KanitAdlandirModalProps) {
  if (!isOpen || !evidenceItem) return null;

  const target = resolveItemStorageTarget(evidenceItem);
  const lockedExt = target ? target.ext : '';
  const currentName =
    typeof evidenceItem?.name === 'string' && evidenceItem.name.trim()
      ? evidenceItem.name.trim()
      : target?.storageFileName || '';

  let initialStem = currentName;
  if (lockedExt && initialStem.toLowerCase().endsWith(lockedExt.toLowerCase())) {
    initialStem = initialStem.slice(0, initialStem.length - lockedExt.length);
  }
  initialStem = initialStem.trim();

  return (
    <KanitAdlandirDialogBody
      key={`${target?.storageKey || 'none'}::${currentName}`}
      onClose={onClose}
      donemId={donemId}
      altOlcutId={altOlcutId}
      evidenceItem={evidenceItem}
      target={target}
      lockedExt={lockedExt}
      currentName={currentName}
      initialStem={initialStem}
      onRenamed={onRenamed}
    />
  );
}

interface KanitAdlandirDialogBodyProps {
  onClose: () => void;
  donemId: string;
  altOlcutId: number | string;
  evidenceItem: any;
  target: CanonicalEvidenceTarget | null;
  lockedExt: string;
  currentName: string;
  initialStem: string;
  onRenamed: (result: { storageKey: string; newName: string; driveStatus?: string }) => void;
}

function KanitAdlandirDialogBody({
  onClose,
  donemId,
  altOlcutId,
  evidenceItem,
  target,
  lockedExt,
  currentName,
  initialStem,
  onRenamed,
}: KanitAdlandirDialogBodyProps) {
  const t = useTranslations('EvidenceRename');
  const [stemInput, setStemInput] = useState(initialStem);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const tryResyncFromServer = async (expectedFinalName: string): Promise<string | null> => {
    if (!donemId || !altOlcutId || !target) return null;
    try {
      const url = new URL('/api/kanit/yeniden-adlandir', window.location.origin);
      url.searchParams.set('donem_id', String(donemId));
      url.searchParams.set('alt_olcut_id', String(altOlcutId));
      url.searchParams.set('target_url', `/api/storage/${target.bucket}/${target.encodedFilePath}`);
      const res = await fetch(url.toString(), { method: 'GET' });
      if (!res.ok) return null;
      const json = await res.json().catch(() => null);
      const resync = matchResyncedDisplayName(json, expectedFinalName);
      if (resync.matched) {
        onRenamed({
          storageKey: resync.storageKey,
          newName: resync.displayName,
        });
        return resync.displayName;
      }
    } catch {
      // Yoksay
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target) {
      setErrorMsg(t('invalid_target'));
      return;
    }

    const clientCheck = sanitizeEvidenceDisplayName(stemInput, lockedExt);
    if (!clientCheck.valid) {
      setErrorMsg(clientCheck.error);
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/kanit/yeniden-adlandir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          donem_id: String(donemId),
          alt_olcut_id: Number(altOlcutId),
          target_url:
            typeof evidenceItem?.url === 'string' && evidenceItem.url.trim()
              ? evidenceItem.url.trim()
              : `/api/storage/${target.bucket}/${target.encodedFilePath}`,
          storage_path:
            typeof evidenceItem?.storagePath === 'string' ? evidenceItem.storagePath : undefined,
          bucket: typeof evidenceItem?.bucket === 'string' ? evidenceItem.bucket : undefined,
          new_name: clientCheck.stem,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        if (res.status >= 500 || res.status === 409) {
          const synced = await tryResyncFromServer(clientCheck.finalName);
          if (synced) {
            toast.success(t('resynced_from_db', { name: synced }));
            onClose();
            return;
          }
        }
        setErrorMsg(json?.error || t('save_error'));
        return;
      }

      const finalName = json.newName || clientCheck.finalName;
      onRenamed({
        storageKey: json.storageKey || target.storageKey,
        newName: finalName,
        driveStatus: json.driveStatus,
      });

      if (json.driveStatus === 'updated') {
        toast.success(t('success_with_drive', { name: finalName }));
      } else if (json.driveStatus === 'deferred') {
        toast.success(t('success_drive_deferred', { name: finalName }), { duration: 5000 });
      } else if (json.driveStatus === 'ambiguous') {
        toast.error(t('success_drive_ambiguous', { name: finalName }), { duration: 6000 });
      } else {
        toast.success(t('success_db_only', { name: finalName }));
      }

      onClose();
    } catch {
      const synced = await tryResyncFromServer(clientCheck.finalName);
      if (synced) {
        toast.success(t('resynced_from_db', { name: synced }));
        onClose();
        return;
      }
      setErrorMsg(t('network_error'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const extLabel = lockedExt || extractLockedExtension(target?.decodedFilePath || '');

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center">
              <FilePenLine className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">{t('modal_title')}</h3>
              <p className="text-[11px] text-slate-500">{t('modal_subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-200/60 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
            <span className="text-[11px] font-semibold text-slate-500 block">{t('current_name')}</span>
            <span className="text-xs font-medium text-slate-800 break-all">{currentName}</span>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              {t('new_name_label')}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={stemInput}
                onChange={e => {
                  setStemInput(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                disabled={isSubmitting || !target}
                placeholder={t('new_name_placeholder')}
                maxLength={175}
                autoFocus
                className="flex-1 px-3.5 py-2.5 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-100"
              />
              {extLabel && (
                <span
                  className="inline-flex items-center gap-1 px-3 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-mono font-bold text-slate-700 shrink-0"
                  title={t('extension_locked_hint')}
                >
                  <Lock className="w-3 h-3 text-slate-400" />
                  {extLabel}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {extLabel ? t('extension_locked_hint') : t('extensionless_hint')}
            </p>
          </div>

          <div className="flex items-start gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{t('instant_sync_note')}</span>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !target}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-xl transition-colors"
            >
              {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {isSubmitting ? t('saving') : t('save_button')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
