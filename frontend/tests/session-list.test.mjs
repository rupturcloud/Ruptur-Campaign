import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire('/ruptur/saas/frontend/package.json');
const ts = require('/ruptur/saas/frontend/node_modules/typescript');

function loadSessionList() {
  const source = fs.readFileSync('/root/ruptur-campaign/frontend/src/utils/sessionList.ts', 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(transpiled, { module: mod, exports: mod.exports });
  return mod.exports;
}

test('sortAndNormalizeSessions sorts deterministically and stabilizes fingerprint', () => {
  const { sortAndNormalizeSessions, sessionsFingerprint } = loadSessionList();
  const s1 = { name: 'Js6dGH_69bc1a56', displayName: 'Js6dGH', status: 'FAILED', provider: 'UAZAPI' };
  const s2 = { name: '1980_69bc1a56', displayName: '1980', status: 'WORKING', provider: 'UAZAPI', me: { id: '553189131980', pushName: 'Oficial' } };
  const s3 = { name: 'YEiBdI_69bc1a56', displayName: 'YEiBdI', status: 'STOPPED', provider: 'UAZAPI' };

  const listA = sortAndNormalizeSessions([s1, s2, s3]);
  const listB = sortAndNormalizeSessions([s3, s1, s2]);
  assert.deepEqual(Array.from(listA.map(x => x.name)), ['1980_69bc1a56', 'YEiBdI_69bc1a56', 'Js6dGH_69bc1a56']);
  assert.equal(sessionsFingerprint(listA), sessionsFingerprint(listB));
});

test('filterSessionsByTab and summarizeSessions separate connected and disconnected/error instances', () => {
  const { filterSessionsByTab, summarizeSessions } = loadSessionList();
  const list = [
    { name: 'a', displayName: 'A', status: 'WORKING', provider: 'UAZAPI' },
    { name: 'b', displayName: 'B', status: 'FAILED', provider: 'UAZAPI' },
    { name: 'c', displayName: 'C', status: 'STOPPED', provider: 'UAZAPI' }
  ];
  assert.deepEqual(Object.assign({}, summarizeSessions(list)), { total: 3, connected: 1, attention: 2 });
  assert.equal(filterSessionsByTab(list, 'CONNECTED').length, 1);
  assert.equal(filterSessionsByTab(list, 'DISCONNECTED').length, 2);
});
