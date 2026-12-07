import fs from 'fs';

let cachedSecret: string | null = null;

export function getJwtSecret(): string {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  if (cachedSecret) {
    return cachedSecret;
  }
  const secretFile = process.env.JWT_SECRET_FILE || '/run/secrets/jwt_secret';
  try {
    if (fs.existsSync(secretFile)) {
      const content = fs.readFileSync(secretFile, 'utf8').trim();
      if (content) {
        cachedSecret = content;
        return content;
      }
    }
  } catch {}
  if (process.env.NODE_ENV !== 'production') {
    return 'astra-online-secure-key-2024';
  }
  throw new Error('JWT_SECRET não configurado');
}
