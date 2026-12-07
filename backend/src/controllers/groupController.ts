import { Response } from 'express';
import { PrismaClient } from '@prisma/client';
import * as XLSX from 'xlsx';
import { AuthenticatedRequest } from '../middleware/auth';
import { uazapiService } from '../services/uazapiService';
import { buildPhoneSearchVariants } from '../services/whatsappTarget';

const prisma = new PrismaClient();
const MIN_GROUP_INFO_INTERVAL_MS = 1200;
const activeExtractions = new Set<string>();
const lastGroupInfoAt = new Map<string, number>();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const phoneOf = (value: any): { phone: string; jid: string } | null => {
  const raw = typeof value === 'string' ? value : value?.phone || value?.Phone || value?.id || value?.ID || value?.jid || value?.JID || value?.user || value?.User;
  if (!raw) return null;
  const rawStr = String(raw).trim();

  // Rejeição categórica de identificadores efêmeros de privacidade de Comunidades (@lid)
  if (rawStr.includes('@lid')) {
    if (typeof value === 'object' && value !== null) {
      const alt = value?.phone || value?.Phone || value?.user || value?.User;
      if (alt && typeof alt === 'string' && !alt.includes('@lid') && (!alt.includes('@') || alt.includes('@s.whatsapp.net'))) {
        return phoneOf(alt);
      }
    }
    return null;
  }

  // Não aceita JIDs de grupos (@g.us), canais (@newsletter), broadcasts (@broadcast), etc.
  if (rawStr.includes('@') && !rawStr.includes('@s.whatsapp.net')) {
    return null;
  }

  const digits = rawStr.split('@')[0].split(':')[0].replace(/\D/g, '');

  // Validação estrita de tamanho E.164 (Telefones reais BR: 10 a 13 dígitos; intl: até 14 dígitos)
  if (digits.length < 10 || digits.length > 14) {
    return null;
  }

  // Validação de DDD para números com DDI 55
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const ddd = parseInt(digits.substring(2, 4), 10);
    if (ddd < 11 || ddd > 99) return null;
  }

  return { phone: digits, jid: `${digits}@s.whatsapp.net` };
};
const rows = (data: any): any[] => Array.isArray(data) ? data : data?.groups || data?.data || data?.response || [];
const participants = (data: any): any[] => data?.participants || data?.Participants || data?.group?.participants || data?.group?.Participants || data?.data?.participants || data?.data?.Participants || [];

function tenant(req: AuthenticatedRequest) { return req.tenantId || null; }
function sessionWhere(req: AuthenticatedRequest, id?: string) {
  return { ...(id ? { id } : {}), tenantId: tenant(req), provider: 'UAZAPI' } as any;
}

export async function listGroups(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req); if (!tenantId) return res.status(400).json({ error: 'Tenant não selecionado' });
  const groups = await prisma.whatsAppGroup.findMany({ where: { tenantId }, include: { session: { select: { name: true, displayName: true, status: true } }, _count: { select: { members: true } } }, orderBy: { nome: 'asc' } });
  res.json(groups);
}

export async function syncGroups(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req); if (!tenantId) return res.status(400).json({ error: 'Tenant não selecionado' });
  const sessions = await prisma.whatsAppSession.findMany({ where: sessionWhere(req, req.body?.sessionId), select: { id: true, name: true, displayName: true } });
  if (!sessions.length) return res.status(400).json({ error: 'Nenhuma conexão UAZAPI encontrada' });
  let count = 0;
  for (const session of sessions) {
    const full = await prisma.whatsAppSession.findUnique({ where: { id: session.id } }); if (!full) continue;
    const client = uazapiService.client(full);
    const allItems: any[] = [];
    for (let offset = 0; offset < 10000; offset += 50) {
      const page = await client.listGroups(50, offset);
      const pageItems = rows(page);
      allItems.push(...pageItems);
      if (pageItems.length < 50) break;
    }
    for (const item of allItems) {
      const jid = String(item.jid || item.JID || item.id || item.groupjid || item.groupJid || ''); if (!jid.includes('@g.us')) continue;
      const name = item.subject || item.Subject || item.name || item.Name || jid;
      const description = item.description || item.Description || item.Topic || null;
      const participantCount = Number(item.size || item.participantsCount || item.participantCount || item.ParticipantCount || item.participants?.length || item.Participants?.length || 0);
      const parentCommunityJid = item.parentCommunityJid || item.ParentCommunityJID || item.LinkedParentJID || null;
      const isCommunity = !!(item.isCommunity || item.IsCommunity || item.IsParent || parentCommunityJid);
      await prisma.whatsAppGroup.upsert({ where: { tenantId_sessionId_jid: { tenantId, sessionId: session.id, jid } }, create: { tenantId, sessionId: session.id, jid, nome: name, descricao: description, participantCount, isCommunity, parentCommunityJid, raw: item, lastSyncedAt: new Date() }, update: { nome: name, descricao: description, participantCount, isCommunity, parentCommunityJid, raw: item, lastSyncedAt: new Date() } });
      count++;
    }
  }
  res.json({ count, groups: await prisma.whatsAppGroup.findMany({ where: { tenantId }, orderBy: { nome: 'asc' } }) });
}

export async function extractGroupLeads(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req); if (!tenantId) return res.status(400).json({ error: 'Tenant não selecionado' });
  const ids: string[] = Array.isArray(req.body?.groupIds) ? [...new Set(req.body.groupIds as string[])] : [];
  if (!ids.length) return res.status(400).json({ error: 'Selecione pelo menos um grupo ou comunidade' });
  const groups = await prisma.whatsAppGroup.findMany({ where: { tenantId, id: { in: ids } }, include: { session: true } });
  const sessionIds = [...new Set(groups.map(group => group.sessionId))].sort();
  if (sessionIds.some(sessionId => activeExtractions.has(sessionId))) return res.status(409).json({ error: 'Já existe uma extração em andamento para uma das instâncias selecionadas. Aguarde a conclusão antes de iniciar outra.' });
  sessionIds.forEach(sessionId => activeExtractions.add(sessionId));
  const result = new Map<string, any>();
  try {
  const extracted: Array<{ group: typeof groups[number]; item: any; parsed: { phone: string; jid: string } }> = [];
  const lidsToResolve: Array<{ group: typeof groups[number]; item: any; lid: string }> = [];

  for (const group of groups) {
    try {
      const previous = lastGroupInfoAt.get(group.sessionId) || 0;
      const remaining = MIN_GROUP_INFO_INTERVAL_MS - (Date.now() - previous);
      if (remaining > 0) await wait(remaining);
      const data = await uazapiService.client(group.session).groupInfo(group.jid);
      lastGroupInfoAt.set(group.sessionId, Date.now());
      for (const item of participants(data)) {
        const rawId = String(item?.id || item?.jid || item?.user || item || '').trim();
        if (rawId.includes('@lid')) {
          lidsToResolve.push({ group, item, lid: rawId });
        } else {
          const parsed = phoneOf(item);
          if (parsed) extracted.push({ group, item, parsed });
        }
      }
    } catch (groupErr: any) {
      console.warn(`[extractGroupLeads] Falha ao extrair participantes do grupo ${group.jid}:`, groupErr?.message || groupErr);
    }
  }

  // Resolução e conversão de @lid em números reais de WhatsApp via UAZAPI /chat/check
  let convertedLidsCount = 0;
  if (lidsToResolve.length > 0) {
    const bySession = new Map<string, typeof lidsToResolve>();
    for (const entry of lidsToResolve) {
      const list = bySession.get(entry.group.sessionId) || [];
      list.push(entry);
      bySession.set(entry.group.sessionId, list);
    }

    for (const [sId, entries] of bySession.entries()) {
      const groupSession = entries[0].group.session;
      const client = uazapiService.client(groupSession);
      const CHUNK = 50;
      for (let i = 0; i < entries.length; i += CHUNK) {
        const slice = entries.slice(i, i + CHUNK);
        const numbers = slice.map(e => e.lid);
        try {
          const results = await client.request('/chat/check', 'POST', { numbers });
          if (Array.isArray(results)) {
            const resultMap = new Map<string, any>();
            results.forEach((r: any) => {
              if (r.query) resultMap.set(r.query, r);
              if (r.lid) resultMap.set(r.lid, r);
            });

            for (const entry of slice) {
              const res = resultMap.get(entry.lid);
              if (res && res.isInWhatsapp && res.jid && res.jid.includes('@s.whatsapp.net')) {
                const phone = res.jid.split('@')[0].replace(/\D/g, '');
                extracted.push({
                  group: entry.group,
                  item: { ...entry.item, realPhone: phone, lid: entry.lid },
                  parsed: { phone, jid: res.jid }
                });
                convertedLidsCount++;
              } else if (res && res.isInWhatsapp) {
                extracted.push({
                  group: entry.group,
                  item: entry.item,
                  parsed: { phone: entry.lid, jid: entry.lid }
                });
                convertedLidsCount++;
              }
            }
          }
        } catch (checkErr: any) {
          console.warn(`[extractGroupLeads] Falha ao converter lote de LIDs via /chat/check:`, checkErr?.message || checkErr);
        }
      }
    }
  }

  if (extracted.length === 0) {
    return res.status(200).json({
      leads: [],
      total: 0,
      convertedLids: 0,
      warning: "Nenhum participante com WhatsApp ativo pôde ser extraído dos grupos selecionados."
    });
  }

  const uniqueLeads = new Map<string, { telefone: string; nome: string; jid: string; lid?: string | null }>();
  for (const { item, parsed } of extracted) {
    if (!parsed || uniqueLeads.has(parsed.phone)) continue;
    uniqueLeads.set(parsed.phone, {
      telefone: parsed.phone,
      jid: parsed.jid,
      lid: item?.lid || null,
      nome: item.name || item.Name || item.pushName || item.PushName || item.notify || item.Notify || `Lead ${parsed.phone}`
    });
  }

  await prisma.$transaction(async tx => {
    await tx.lead.createMany({ data: [...uniqueLeads.values()].map(lead => ({ tenantId, ...lead, tags: [] })), skipDuplicates: true });
    const leads = await tx.lead.findMany({ where: { tenantId, telefone: { in: [...uniqueLeads.keys()] } }, select: { id: true, nome: true, telefone: true } });
    const leadsByPhone = new Map(leads.map(lead => [lead.telefone, lead]));
    await tx.groupLead.createMany({ data: extracted.flatMap(({ group, parsed }) => { const lead = parsed && leadsByPhone.get(parsed.phone); return lead ? [{ tenantId, groupId: group.id, leadId: lead.id }] : []; }), skipDuplicates: true });
    for (const { group, parsed } of extracted) { const lead = parsed && leadsByPhone.get(parsed.phone); if (lead) result.set(parsed.phone, { id: lead.id, nome: lead.nome, telefone: lead.telefone, groupId: group.id, groupName: group.nome }); }
  });
  res.json({ leads: [...result.values()], total: result.size, convertedLids: convertedLidsCount });
  } finally {
    sessionIds.forEach(sessionId => activeExtractions.delete(sessionId));
  }
}

export async function listLeadLists(req: AuthenticatedRequest, res: Response) { res.json(await prisma.leadList.findMany({ where: { tenantId: tenant(req)! }, include: { _count: { select: { members: true } } }, orderBy: { updatedAt: 'desc' } })); }
export async function createLeadList(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req)!; const { nome, descricao, motivo, leadIds } = req.body;
  if (!nome) return res.status(400).json({ error: 'Nome da lista é obrigatório' });
  const list = await prisma.$transaction(async tx => { const created = await tx.leadList.create({ data: { tenantId, nome, descricao, motivo, createdBy: req.user?.id } }); if (Array.isArray(leadIds) && leadIds.length) await tx.leadListMember.createMany({ data: leadIds.map((leadId: string) => ({ tenantId, listId: created.id, leadId, sourceType: 'group' })), skipDuplicates: true }); return created; });
  res.status(201).json(list);
}
export async function getLeadList(req: AuthenticatedRequest, res: Response) { const list = await prisma.leadList.findFirst({ where: { id: req.params.id, tenantId: tenant(req)! }, include: { members: { include: { lead: true } } } }); if (!list) return res.status(404).json({ error: 'Lista não encontrada' }); res.json(list); }
export async function addListMembers(req: AuthenticatedRequest, res: Response) { const list = await prisma.leadList.findFirst({ where: { id: req.params.id, tenantId: tenant(req)! } }); if (!list) return res.status(404).json({ error: 'Lista não encontrada' }); const ids = Array.isArray(req.body?.leadIds) ? req.body.leadIds : []; await prisma.leadListMember.createMany({ data: ids.map((leadId: string) => ({ tenantId: list.tenantId, listId: list.id, leadId })), skipDuplicates: true }); res.json({ added: ids.length }); }
async function upsertPromotedContact(
  tx: any,
  tenantId: string,
  lead: { nome: string; telefone: string; tags: string[] },
  categoryId: string | null,
  extraTags: string[]
) {
  const variants = buildPhoneSearchVariants(lead.telefone);
  const current = await tx.contact.findFirst({ where: { tenantId, telefone: { in: variants } } });
  const tags = [...new Set([...(current?.tags || []), ...(lead.tags || []), ...extraTags])];
  return current
    ? tx.contact.update({
        where: { id: current.id },
        data: {
          nome: lead.nome || current.nome,
          telefone: lead.telefone || current.telefone,
          tags,
          ...(categoryId ? { categoriaId: categoryId } : {})
        }
      })
    : tx.contact.create({
        data: {
          tenantId,
          nome: lead.nome,
          telefone: lead.telefone,
          tags,
          ...(categoryId ? { categoriaId: categoryId } : {})
        }
      });
}

export async function promoteLeads(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req)!;
  const ids = Array.isArray(req.body?.leadIds) ? req.body.leadIds : [];
  const tag = String(req.body?.tag || req.body?.categoryName || '').trim();
  const leads = await prisma.lead.findMany({ where: { tenantId, id: { in: ids } } });
  const result = await prisma.$transaction(async tx => {
    let category: { id: string; nome: string } | null = null;
    if (tag) {
      category = await tx.category.findFirst({ where: { tenantId, nome: { equals: tag, mode: 'insensitive' } } });
      if (!category) {
        category = await tx.category.create({
          data: { tenantId, nome: tag, cor: '#6366f1', descricao: 'Categoria criada a partir da extração de grupos WhatsApp' }
        });
      }
    }
    const contacts = await Promise.all(
      leads.map(lead => upsertPromotedContact(tx, tenantId, lead, category?.id || null, tag ? [tag] : []))
    );
    return { contacts, category };
  });
  res.json({ count: result.contacts.length, categoryId: result.category?.id || null, categoryName: result.category?.nome || null, contacts: result.contacts });
}

export async function promoteLeadList(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req)!;
  const list = await prisma.leadList.findFirst({
    where: { id: req.params.id, tenantId },
    include: { members: { include: { lead: true } } }
  });
  if (!list) return res.status(404).json({ error: 'Lista não encontrada' });
  const categoryName = String(req.body?.categoryName || list.nome).trim();
  const result = await prisma.$transaction(async tx => {
    let category = await tx.category.findFirst({ where: { tenantId, nome: { equals: categoryName, mode: 'insensitive' } } });
    if (!category) {
      category = await tx.category.create({
        data: { tenantId, nome: categoryName, cor: '#6366f1', descricao: list.motivo || 'Lista extraída de grupos WhatsApp' }
      });
    }
    const contacts = await Promise.all(
      list.members.map(member => upsertPromotedContact(tx, tenantId, member.lead, category!.id, [categoryName]))
    );
    return { contacts, category };
  });
  res.json({
    count: result.contacts.length,
    categoryId: result.category.id,
    categoryName: result.category.nome,
    phones: list.members.map(m => m.lead.telefone)
  });
}

export async function deleteLeadList(req: AuthenticatedRequest, res: Response) {
  const tenantId = tenant(req)!;
  const list = await prisma.leadList.findFirst({ where: { id: req.params.id, tenantId } });
  if (!list) return res.status(404).json({ error: 'Lista não encontrada' });
  await prisma.$transaction([
    prisma.leadListMember.deleteMany({ where: { listId: list.id, tenantId } }),
    prisma.leadList.delete({ where: { id: list.id } })
  ]);
  res.json({ deleted: true, id: list.id });
}
export async function exportLeadList(req: AuthenticatedRequest, res: Response) { const list = await prisma.leadList.findFirst({ where: { id: req.params.id, tenantId: tenant(req)! }, include: { members: { include: { lead: true } } } }); if (!list) return res.status(404).json({ error: 'Lista não encontrada' }); const data = list.members.map(m => ({ nome: m.lead.nome, telefone: m.lead.telefone, tags: m.lead.tags.join(',') })); const format = String(req.query.format || 'csv'); if (format === 'txt') { res.type('text/plain').send(data.map(x => x.telefone).join('\n')); return; } if (format === 'xlsx') { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Leads'); const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buffer); return; } res.type('text/csv').send(['nome,telefone,tags', ...data.map(x => `${JSON.stringify(x.nome)},${x.telefone},${JSON.stringify(x.tags)}`)].join('\n')); }
