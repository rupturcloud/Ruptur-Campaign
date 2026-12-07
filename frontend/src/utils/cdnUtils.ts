export function isWhatsAppCdnValid(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.hostname.includes('whatsapp.net')) {
      const oe = u.searchParams.get('oe');
      if (oe) {
        const expUnix = parseInt(oe, 16);
        if (!isNaN(expUnix)) {
          // If expired (or expiring right now), do not load to avoid 403/404 console errors
          if (Date.now() / 1000 >= expUnix) {
            return false;
          }
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}
