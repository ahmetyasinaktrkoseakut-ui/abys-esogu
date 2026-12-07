import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

// Resolve Next.js `@/` and extensionless `.ts` imports and strip TS types via TypeScript compiler under plain `node`
registerHooks({
  resolve(specifier, context, nextResolve) {
    let baseCandidate = null;
    if (specifier.startsWith('@/')) {
      baseCandidate = path.resolve(process.cwd(), specifier.slice(2));
    } else if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file:') &&
      !/\.[a-z0-9]+$/i.test(specifier)
    ) {
      baseCandidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    }

    if (baseCandidate) {
      for (const ext of ['', '.ts', '.tsx', '.js', '.mjs']) {
        const candidate = `${baseCandidate}${ext}`;
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
      const filePath = fileURLToPath(url);
      const source = fs.readFileSync(filePath, 'utf8');
      const transpiled = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          verbatimModuleSyntax: false,
        },
      });
      return {
        format: 'module',
        shortCircuit: true,
        source: transpiled.outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  buildOdrSaveRpcPayload,
  buildPukoSaveRpcPayload,
  determineOdrSaveMode,
  determinePukoSaveMode,
  mapApprovalRpcErrorToHttp,
  shouldRunApprovalSideEffects,
  validateApprovalScopeConsistency,
} = await import('../lib/odrKanitSync.ts');

// 1. ÖDR kısmi anket güncellemesi: stale existingRecord metni RPC'ye taşınmamalı
const existingOdr = {
  icerik: '<p>Eski DB TR metni (stale)</p>',
  icerik_en: '<p>Old DB EN text (stale)</p>',
  birim_anket_degerlendirmesi: 'Eski birim yorumu',
  yonetici_anket_analizi: 'Eski yonetici analizi',
};

const partialOdrIncoming = {
  birim_anket_degerlendirmesi: 'Guncel birim anket degerlendirmesi',
};

const odrSaveMode = determineOdrSaveMode({
  existingRecord: existingOdr,
  incoming: partialOdrIncoming,
});
assert.equal(odrSaveMode, 'full', 'Kısmi anket güncellemesi full modda olmalı');

const odrRpcArgs = buildOdrSaveRpcPayload({
  donemId: '11111111-1111-4111-8111-111111111111',
  altOlcutId: 34,
  clientKanitlar: [],
  baseIdentities: [],
  saveMode: odrSaveMode,
  incoming: partialOdrIncoming,
  isAdmin: false,
});
assert.equal(odrRpcArgs.p_save_mode, 'full');
assert.equal(odrRpcArgs.p_icerik, null, 'Gönderilmeyen icerik null kalmalı, stale DB metni taşınmamalı');
assert.equal(odrRpcArgs.p_icerik_en, null, 'Gönderilmeyen icerik_en null kalmalı, stale DB metni taşınmamalı');
assert.equal(odrRpcArgs.p_update_birim_anket, true);
assert.equal(odrRpcArgs.p_birim_anket, 'Guncel birim anket degerlendirmesi');
assert.equal(odrRpcArgs.p_update_yonetici_anket, false);

// 2. PUKÖ kısmi risk/öneri güncellemesi: stale existingRecord.aciklama RPC'ye taşınmamalı
const existingPuko = {
  aciklama: '<p>Eski DB aciklama (stale)</p>',
  risk_analizi: 'Eski risk',
  ust_birim_onerileri: [{ birim: 'Dekanlık', oneri: 'Eski' }],
};

const partialPukoIncoming = {
  risk_analizi: 'Yeni risk analizi',
  ust_birim_onerileri: [{ birim: 'Rektörlük', oneri: 'Yeni' }],
};

const pukoSaveMode = determinePukoSaveMode({
  existingRecord: existingPuko,
  incoming: partialPukoIncoming,
});
assert.equal(pukoSaveMode, 'full', 'Kısmi risk/öneri güncellemesi full modda olmalı');

const pukoRpcArgs = buildPukoSaveRpcPayload({
  donemId: '11111111-1111-4111-8111-111111111111',
  altOlcutId: 34,
  stage: 'uygulama',
  clientKanitlar: [],
  baseIdentities: [],
  saveMode: pukoSaveMode,
  incoming: partialPukoIncoming,
  userId: '44444444-4444-4444-8444-444444444444',
  isAdmin: false,
});
assert.equal(pukoRpcArgs.p_save_mode, 'full');
assert.equal(pukoRpcArgs.p_aciklama, null, 'Gönderilmeyen aciklama null kalmalı, stale aciklama taşınmamalı');
assert.equal(pukoRpcArgs.p_update_risk_analizi, true);
assert.equal(pukoRpcArgs.p_risk_analizi, 'Yeni risk analizi');
assert.equal(pukoRpcArgs.p_update_ust_birim, true);

// 3. Değişmemiş içerik -> evidence_only
const unchangedOdrMode = determineOdrSaveMode({
  existingRecord: existingOdr,
  incoming: { icerik: existingOdr.icerik, icerik_en: existingOdr.icerik_en },
});
assert.equal(unchangedOdrMode, 'evidence_only');

const unchangedPukoMode = determinePukoSaveMode({
  existingRecord: existingPuko,
  incoming: { aciklama: existingPuko.aciklama },
});
assert.equal(unchangedPukoMode, 'evidence_only');

// 4. Kapsam tutarlılığı kontrolü
const sampleReport = { alt_olcut_id: '34', donem_id: '11111111-1111-4111-8111-111111111111' };
assert.deepEqual(
  validateApprovalScopeConsistency({ report: sampleReport }),
  { valid: true }
);
assert.deepEqual(
  validateApprovalScopeConsistency({
    report: sampleReport,
    altOlcutId: 34,
    donemId: '11111111-1111-4111-8111-111111111111',
  }),
  { valid: true }
);
assert.equal(
  validateApprovalScopeConsistency({ report: sampleReport, altOlcutId: 35 }).valid,
  false
);
assert.equal(
  validateApprovalScopeConsistency({
    report: sampleReport,
    donemId: '22222222-2222-4222-8222-222222222222',
  }).valid,
  false
);

// 5. RPC hata eşleme ve yinelenen çağrı yan etki engeli
assert.equal(mapApprovalRpcErrorToHttp({ message: 'E_PERIOD_NOT_FOUND' })?.status, 404);
assert.equal(mapApprovalRpcErrorToHttp({ message: 'E_ODR_NOT_FOUND' })?.status, 404);
assert.equal(mapApprovalRpcErrorToHttp({ message: 'E_PERIOD_SEALED' })?.status, 400);
assert.equal(mapApprovalRpcErrorToHttp({ message: 'E_PERIOD_INACTIVE' })?.status, 400);
assert.equal(mapApprovalRpcErrorToHttp({ message: 'E_ODR_SCOPE_MISMATCH' })?.status, 400);
assert.equal(mapApprovalRpcErrorToHttp({ message: 'E_INVALID_INPUT' })?.status, 400);
assert.equal(mapApprovalRpcErrorToHttp({ code: '55P03', message: 'lock not available' })?.status, 409);
assert.equal(mapApprovalRpcErrorToHttp({ code: '40P01', message: 'deadlock detected' })?.status, 409);
assert.equal(mapApprovalRpcErrorToHttp({ message: 'unexpected error' }), null);

assert.equal(shouldRunApprovalSideEffects({ duplicate: true }), false);
assert.equal(shouldRunApprovalSideEffects({ duplicate: false }), true);
assert.equal(shouldRunApprovalSideEffects({}), true);
assert.equal(shouldRunApprovalSideEffects(null), false);

console.log('ALL UNIT TESTS FOR ODR/PUKO SAVE PAYLOADS & APPROVAL GUARD PASSED!');
