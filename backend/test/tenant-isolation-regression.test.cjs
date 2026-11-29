const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');

const servicePath = path.resolve(__dirname, __dirname.endsWith('test') ? '../dist/services/whatsappSessionService' : './dist/services/whatsappSessionService');
const { WhatsAppSessionService } = require(servicePath);

const prisma = new PrismaClient();
const JWT_SECRET = process.env.JWT_SECRET || 'secret';
const BASE_URL = process.env.TEST_API_URL || 'http://localhost:3001';

const STEPHANIE_EMAIL = 'stephaniegabrielledefreitas@gmail.com';
const STEPHANIE_TENANT_ID = '53e60fc9-35bd-4ea7-8ac1-bb4864a7e57a';
const DIEGO_EMAIL = 'diegoizac@gmail.com';
const MASTER_TENANT_ID = '69bc1a56-27c8-4173-9aac-c7aba751b8bb';

describe('Multi-Tenant Isolation Anti-Regression Suite', () => {
  let stephanieUser;
  let diegoUser;
  let stephanieToken;
  let diegoToken;

  test('setup test users and signed JWT tokens', async () => {
    stephanieUser = await prisma.user.findFirst({ where: { email: STEPHANIE_EMAIL } });
    assert.ok(stephanieUser, 'Stephanie user must exist');
    assert.equal(stephanieUser.role, 'USER');
    assert.equal(stephanieUser.tenantId, STEPHANIE_TENANT_ID);

    diegoUser = await prisma.user.findFirst({ where: { email: DIEGO_EMAIL } });
    assert.ok(diegoUser, 'Diego user must exist');
    assert.equal(diegoUser.role, 'SUPERADMIN');
    assert.equal(diegoUser.tenantId, MASTER_TENANT_ID);

    stephanieToken = jwt.sign(
      { userId: stephanieUser.id, email: stephanieUser.email, role: stephanieUser.role, tenantId: stephanieUser.tenantId },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    diegoToken = jwt.sign(
      { userId: diegoUser.id, email: diegoUser.email, role: diegoUser.role, tenantId: diegoUser.tenantId },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
  });

  test('Stephanie (USER) receives exactly 0 sessions on /api/waha/sessions', async () => {
    const res = await fetch(`${BASE_URL}/api/waha/sessions`, {
      headers: { Authorization: `Bearer ${stephanieToken}` }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data), 'Response must be an array');
    assert.equal(data.length, 0, 'Stephanie must see exactly 0 sessions in /api/waha/sessions');
  });

  test('Stephanie (USER) receives exactly 0 sessions on /api/campaigns/sessions', async () => {
    const res = await fetch(`${BASE_URL}/api/campaigns/sessions`, {
      headers: { Authorization: `Bearer ${stephanieToken}` }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data), 'Response must be an array');
    assert.equal(data.length, 0, 'Stephanie must see exactly 0 sessions in /api/campaigns/sessions');
  });

  test('Stephanie (USER) cannot spoof X-Tenant-Id to access master tenant sessions', async () => {
    const resWaha = await fetch(`${BASE_URL}/api/waha/sessions`, {
      headers: {
        Authorization: `Bearer ${stephanieToken}`,
        'X-Tenant-Id': MASTER_TENANT_ID
      }
    });
    const dataWaha = await resWaha.json();
    assert.equal(dataWaha.length, 0, 'Spoofed X-Tenant-Id must not leak waha sessions');

    const resCamp = await fetch(`${BASE_URL}/api/campaigns/sessions`, {
      headers: {
        Authorization: `Bearer ${stephanieToken}`,
        'X-Tenant-Id': MASTER_TENANT_ID
      }
    });
    const dataCamp = await resCamp.json();
    assert.equal(dataCamp.length, 0, 'Spoofed X-Tenant-Id must not leak campaign sessions');
  });

  test('Diego (SUPERADMIN) sees all active fleet instances on /api/waha/sessions', async () => {
    const res = await fetch(`${BASE_URL}/api/waha/sessions`, {
      headers: { Authorization: `Bearer ${diegoToken}` }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data), 'Response must be an array');
    assert.ok(data.length > 0, 'Superadmin must see fleet sessions');
    for (const session of data) {
      assert.ok(session.name, 'Session must have a name');
    }
  });

  test('Diego (SUPERADMIN) sees all working sessions on /api/campaigns/sessions', async () => {
    const res = await fetch(`${BASE_URL}/api/campaigns/sessions`, {
      headers: { Authorization: `Bearer ${diegoToken}` }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data), 'Response must be an array');
    assert.ok(data.length > 0, 'Superadmin must see active campaign sessions');
  });

  test('Diego (SUPERADMIN) can filter by tenant using X-Tenant-Id', async () => {
    const res = await fetch(`${BASE_URL}/api/campaigns/sessions`, {
      headers: {
        Authorization: `Bearer ${diegoToken}`,
        'X-Tenant-Id': STEPHANIE_TENANT_ID
      }
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data));
    assert.equal(data.length, 0, 'Filtering by Stephanie tenant must yield 0 sessions');
  });

  test('WhatsAppSessionService strictly isolates sessions by tenantId', async () => {
    const stephSessions = await WhatsAppSessionService.getAllSessions(STEPHANIE_TENANT_ID);
    assert.equal(stephSessions.length, 0, 'Stephanie tenant must have 0 sessions via service');

    const allSessions = await WhatsAppSessionService.getAllSessions(undefined);
    assert.ok(allSessions.length > 0, 'Unfiltered service call returns fleet sessions');

    // Trying to get a fleet session using Stephanie tenantId must throw
    const fleetSessionName = allSessions[0].name;
    await assert.rejects(
      async () => {
        await WhatsAppSessionService.getSession(fleetSessionName, STEPHANIE_TENANT_ID);
      },
      /Sessão não encontrada/
    );
  });

  test('Database has 0 contaminated or orphan sessions in Stephanie tenant', async () => {
    const contaminated = await prisma.whatsAppSession.findMany({
      where: { tenantId: STEPHANIE_TENANT_ID }
    });
    assert.equal(contaminated.length, 0, 'Zero contaminated sessions in Stephanie tenant in DB');
  });
});
