import { UazapiClient } from './uazapiClient';

export interface ParsedWhatsAppTarget {
  kind: 'lid' | 'jid' | 'group' | 'phone';
  value: string;
  digits: string;
  dedupKey: string;
}

export interface HybridCheckResult {
  exists: boolean;
  validPhone: string;
  resolvedPhone?: string;
  wasFallbackLid?: boolean;
}

/**
 * Parses a WhatsApp target supporting phone numbers, E.164, @s.whatsapp.net, @lid, and @g.us.
 */
export function parseWhatsAppTarget(rawValue: unknown): ParsedWhatsAppTarget {
  const raw = String(rawValue ?? '').trim();
  if (!raw) {
    throw new Error('Número WhatsApp obrigatório.');
  }

  const lidMatch = raw.match(/^(\d+)@lid$/i);
  if (lidMatch) {
    const digits = lidMatch[1];
    const value = `${digits}@lid`;
    return { kind: 'lid', value, digits, dedupKey: value };
  }

  const jidMatch = raw.match(/^(\d+)@s\.whatsapp\.net$/i);
  if (jidMatch) {
    const digits = jidMatch[1];
    return { kind: 'jid', value: `${digits}@s.whatsapp.net`, digits, dedupKey: digits };
  }

  const groupMatch = raw.match(/^(\d+(?:-\d+)?)@g\.us$/i);
  if (groupMatch) {
    const value = `${groupMatch[1]}@g.us`;
    return { kind: 'group', value, digits: groupMatch[1].replace(/\D/g, ''), dedupKey: value };
  }

  if (raw.includes('@')) {
    throw new Error(`Identificador WhatsApp inválido: ${raw}`);
  }

  const digits = raw.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    throw new Error(`Número inválido: ${raw}. Use DDI e somente números, por exemplo 5511999999999, ou JID @lid.`);
  }

  return { kind: 'phone', value: digits, digits, dedupKey: digits };
}

/**
 * Parses a multiline/delimited manual target string while preserving @lid and @s.whatsapp.net suffixes.
 */
export function parseManualTargets(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const normalized = value.replace(/\\r\\n|\\n|\\r|\r\n|\r/g, '\n');
  const tokens = normalized.split(/[\s,;]+/).map(item => item.trim()).filter(Boolean);
  const targets: string[] = [];
  const seenKeys = new Set<string>();
  for (const token of tokens) {
    if (!token.replace(/\D/g, '') && !token.includes('@')) continue;
    const parsed = parseWhatsAppTarget(token);
    if (!seenKeys.has(parsed.dedupKey)) {
      seenKeys.add(parsed.dedupKey);
      targets.push(parsed.value);
    }
  }
  return targets;
}

/**
 * Computes a collision-free deduplication key (keeps @lid distinct from phone digits).
 */
export function targetDedupKey(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d+@lid$/i.test(raw)) return raw.toLowerCase();
  if (/^\d+(?:-\d+)?@g\.us$/i.test(raw)) return raw.toLowerCase();
  if (/^\d+@s\.whatsapp\.net$/i.test(raw)) return raw.split('@')[0];
  return raw.replace(/\D/g, '') || raw.toLowerCase();
}

/**
 * Builds DB/queue search variants for a target without merging @lid with @s.whatsapp.net numbers.
 */
export function buildPhoneSearchVariants(value: unknown): string[] {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  if (/^\d+@lid$/i.test(raw)) {
    const lower = raw.toLowerCase();
    const digits = lower.split('@')[0];
    return Array.from(new Set([raw, lower, digits]));
  }
  const digits = raw.split('@')[0].split(':')[0].replace(/\D/g, '');
  if (!digits) return [raw];
  return Array.from(new Set([raw, digits, `+${digits}`, `${digits}@s.whatsapp.net`]));
}

/**
 * Checks a contact in UAZAPI supporting phone, @s.whatsapp.net, @lid, and bare LID digits fallback.
 */
export async function checkUazapiHybridContact(
  client: Pick<UazapiClient, 'checkContact'>,
  rawTarget: string
): Promise<HybridCheckResult> {
  const target = String(rawTarget || '').trim();
  const primary = await client.checkContact(target);
  if (primary.exists) {
    const validPhone = primary.validPhone || target;
    const resolvedPhone = validPhone.includes('@s.whatsapp.net')
      ? validPhone.split('@')[0].replace(/\D/g, '')
      : undefined;
    return {
      exists: true,
      validPhone,
      resolvedPhone,
      wasFallbackLid: false,
    };
  }

  // Fallback for legacy bare-digit LIDs (12-16 digits stored without @lid suffix)
  if (!target.includes('@')) {
    const digits = target.replace(/\D/g, '');
    if (digits.length >= 12 && digits.length <= 16) {
      const lidTarget = `${digits}@lid`;
      try {
        const lidResult = await client.checkContact(lidTarget);
        if (lidResult.exists) {
          const validPhone = lidResult.validPhone || lidTarget;
          const resolvedPhone = validPhone.includes('@s.whatsapp.net')
            ? validPhone.split('@')[0].replace(/\D/g, '')
            : undefined;
          return {
            exists: true,
            validPhone,
            resolvedPhone,
            wasFallbackLid: true,
          };
        }
      } catch {
        // Ignore fallback lookup errors; preserve primary negative check.
      }
    }
  }

  return { exists: false, validPhone: primary.validPhone || target };
}
