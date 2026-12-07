const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ContactService } = require('../dist/services/contactService');
const { normalizeUazapiNumber, UazapiClient } = require('../dist/services/uazapiClient');
const { parseManualTargets, targetDedupKey, buildPhoneSearchVariants, checkUazapiHybridContact } = require('../dist/services/whatsappTarget');

test('GREEN-1: ContactService.normalizePhone preserves @lid without corrupting with +55 or throwing', () => {
  assert.equal(ContactService.normalizePhone('100773035798582@lid'), '100773035798582@lid');
  assert.equal(ContactService.normalizePhone('4630662619376@lid'), '4630662619376@lid');
  assert.equal(ContactService.normalizePhone('5531989131980@s.whatsapp.net'), '+5531989131980');
  assert.equal(ContactService.normalizePhone('31989131980'), '+5531989131980');
});

test('GREEN-2: whatsappTarget helper parses hybrid manual targets (phone, @lid, @s.whatsapp.net) without stripping JID suffix', () => {
  const parsed = parseManualTargets('5531989131980\n64313544990826@lid\n5531981139540@s.whatsapp.net');
  assert.deepEqual(parsed, ['5531989131980', '64313544990826@lid', '5531981139540@s.whatsapp.net']);
  assert.equal(targetDedupKey('64313544990826@lid'), '64313544990826@lid');
  assert.equal(targetDedupKey('+5531989131980'), '5531989131980');
  assert.equal(targetDedupKey('5531989131980@s.whatsapp.net'), '5531989131980');
  assert.deepEqual(buildPhoneSearchVariants('64313544990826@lid'), ['64313544990826@lid', '64313544990826']);
});

test('GREEN-3: Hybrid UAZAPI resolver handles @lid native + bare LID digits fallback + direct @lid send + true invalid number rejection', async (t) => {
  const sentTargets = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/chat/check') {
      const q = body.numbers?.[0];
      if (q === '64313544990826@lid') {
        return res.end(JSON.stringify([{ query: q, isInWhatsapp: true, jid: '5516995208285@s.whatsapp.net', lid: q }]));
      }
      if (q === '888888888888888@lid') {
        return res.end(JSON.stringify([{ query: q, isInWhatsapp: true, jid: '' }]));
      }
      return res.end(JSON.stringify([{ query: q, isInWhatsapp: false, jid: '' }]));
    }
    if (req.url === '/send/text' || req.url === '/send/menu') {
      sentTargets.push({ url: req.url, number: body.number });
      return res.end(JSON.stringify({ messageid: 'msg-hybrid-1' }));
    }
    res.end('{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });

  const client = new UazapiClient(`http://127.0.0.1:${server.address().port}`, 'tok', 1000);

  // 1. Bare LID digits fallback -> resolves to @s.whatsapp.net via @lid retry
  const bareLid = await checkUazapiHybridContact(client, '64313544990826');
  assert.equal(bareLid.exists, true);
  assert.equal(bareLid.validPhone, '5516995208285@s.whatsapp.net');
  assert.equal(bareLid.resolvedPhone, '5516995208285');
  assert.equal(bareLid.wasFallbackLid, true);
  await client.send(bareLid.validPhone, { text: 'Teste resolvido' });

  // 2. Explicit @lid when Meta returns empty jid but isInWhatsapp: true -> keeps @lid for direct UAZAPI send
  const directLid = await checkUazapiHybridContact(client, '888888888888888@lid');
  assert.equal(directLid.exists, true);
  assert.equal(directLid.validPhone, '888888888888888@lid');
  assert.equal(normalizeUazapiNumber(directLid.validPhone), '888888888888888@lid');
  await client.sendComposition(directLid.validPhone, { type: 'button', text: 'Teste LID direto', buttons: [{ text: 'OK', value: 'OK' }] });

  // 3. Genuinely non-existent number -> stays false
  const invalid = await checkUazapiHybridContact(client, '5531000000000');
  assert.equal(invalid.exists, false);

  assert.deepEqual(sentTargets, [
    { url: '/send/text', number: '5516995208285@s.whatsapp.net' },
    { url: '/send/menu', number: '888888888888888@lid' },
  ]);
});
