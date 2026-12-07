const test = require('node:test');
const assert = require('node:assert/strict');

const {
  sortSessionsStable,
  findStaleUazapiSessionIds,
  hasSessionSnapshotChanged,
  shouldRunThrottledAction
} = require('../dist/services/sessionStability');

test('sortSessionsStable keeps deterministic order even when updatedAt/input order scrambles', () => {
  const inputA = [
    { name: 'z_err_69bc1a56', displayName: 'Zebra', status: 'FAILED' },
    { name: 'a_stop_69bc1a56', displayName: 'Alpha', status: 'STOPPED' },
    { name: '1980_69bc1a56', displayName: '1980', status: 'WORKING' },
    { name: 'diego_69bc1a56', displayName: 'Diego 9540', status: 'WORKING' },
    { name: 'qr_69bc1a56', displayName: 'QR Novo', status: 'SCAN_QR_CODE' }
  ];
  const inputB = [inputA[4], inputA[0], inputA[3], inputA[1], inputA[2]];

  const sortedA = sortSessionsStable(inputA).map(s => s.name);
  const sortedB = sortSessionsStable(inputB).map(s => s.name);

  assert.deepEqual(sortedA, [
    '1980_69bc1a56',
    'diego_69bc1a56',
    'qr_69bc1a56',
    'a_stop_69bc1a56',
    'z_err_69bc1a56'
  ]);
  assert.deepEqual(sortedA, sortedB);
});

test('findStaleUazapiSessionIds identifies removed ghost UAZAPI rows while keeping live & WAHA rows', () => {
  const dbRows = [
    { id: '1', name: '1980_69bc1a56', displayName: '1980', provider: 'UAZAPI', uazapiHost: 'https://ruptur001.uazapi.com', uazapiInstanceId: 'id-1980' },
    { id: '2', name: 'Js6dGH_69bc1a56', displayName: 'Js6dGH', provider: 'UAZAPI', uazapiHost: 'https://ruptur001.uazapi.com', uazapiInstanceId: 'id-ghost-1' },
    { id: '3', name: 'waha_live', displayName: 'waha_live', provider: 'WAHA', uazapiHost: null, uazapiInstanceId: null },
    { id: '4', name: 'other_host', displayName: 'OtherHost', provider: 'UAZAPI', uazapiHost: 'https://custom.uazapi.com', uazapiInstanceId: 'id-other' }
  ];
  const stale = findStaleUazapiSessionIds(dbRows, {
    host: 'https://ruptur001.uazapi.com',
    remoteIdentities: new Set(['id-1980']),
    remoteNames: new Set(['1980', '1980_69bc1a56'])
  });
  assert.deepEqual(stale, ['2']);
});

test('hasSessionSnapshotChanged avoids redundant DB writes when snapshot is unchanged', () => {
  const existing = {
    status: 'WORKING',
    meId: '553189131980',
    meJid: '553189131980@s.whatsapp.net',
    meLid: '123@lid',
    mePushName: 'Conta Oficial',
    profilePicUrl: 'https://pic/1.jpg',
    qr: null
  };
  assert.equal(hasSessionSnapshotChanged(existing, { ...existing }), false);
  assert.equal(hasSessionSnapshotChanged(existing, { ...existing, status: 'STOPPED' }), true);
  assert.equal(hasSessionSnapshotChanged(existing, { ...existing, mePushName: 'Novo Nome' }), true);
});

test('shouldRunThrottledAction enforces cooldown unless forced', () => {
  const cache = new Map();
  assert.equal(shouldRunThrottledAction(cache, 't1', 30000, false, 1000), true);
  assert.equal(shouldRunThrottledAction(cache, 't1', 30000, false, 15000), false);
  assert.equal(shouldRunThrottledAction(cache, 't1', 30000, true, 15000), true);
  assert.equal(shouldRunThrottledAction(cache, 't1', 30000, false, 46000), true);
});
