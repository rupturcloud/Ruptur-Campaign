import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body, validationResult } from 'express-validator';
import { PrismaClient } from '@prisma/client';
import { AuthenticatedRequest } from '../middleware/auth';
import crypto from 'crypto';
import { getJwtSecret } from '../utils/jwtSecret';

const prisma = new PrismaClient();

const getSecret = () => getJwtSecret();
const JWT_EXPIRES_IN: string = process.env.JWT_EXPIRES_IN || '24h';

interface UserResponse {
  id: string;
  nome: string;
  email: string;
  role: string;
  ativo: boolean;
  ultimoLogin?: Date | null;
  criadoEm: Date;
}

const generateToken = (userId: string, email: string, role: string, tenantId?: string): string => {
  const payload = { userId, email, role, tenantId };
  return jwt.sign(payload, getSecret(), { expiresIn: JWT_EXPIRES_IN } as jwt.SignOptions);
};

const sanitizeUser = (user: any): UserResponse => {
  const { senha, ...userWithoutPassword } = user;
  return userWithoutPassword;
};

export const authValidators = {
  login: [
    body('email')
      .isEmail()
      .withMessage('E-mail inválido')
      .normalizeEmail(),
    body('senha')
      .isLength({ min: 6 })
      .withMessage('Senha deve ter pelo menos 6 caracteres')
  ],
  register: [
    body('nome')
      .isLength({ min: 2 })
      .withMessage('Nome deve ter pelo menos 2 caracteres')
      .trim(),
    body('email')
      .isEmail()
      .withMessage('E-mail inválido')
      .normalizeEmail(),
    body('senha')
      .isLength({ min: 6 })
      .withMessage('Senha deve ter pelo menos 6 caracteres')
      .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
      .withMessage('Senha deve conter pelo menos uma letra minúscula, uma maiúscula e um número'),
    body('role')
      .optional()
      .isIn(['ADMIN', 'USER'])
      .withMessage('Role deve ser ADMIN ou USER')
  ]
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        message: 'Dados inválidos',
        errors: errors.array()
      });
      return;
    }

    const { email, senha } = req.body;

    // Buscar usuário por email com informações do tenant
    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        tenant: {
          select: {
            id: true,
            slug: true,
            name: true,
            active: true
          }
        }
      }
    });

    if (!user) {
      res.status(401).json({
        success: false,
        message: 'Credenciais inválidas'
      });
      return;
    }

    if (!user.ativo) {
      res.status(401).json({
        success: false,
        message: 'Usuário inativo. Entre em contato com o administrador.'
      });
      return;
    }

    // Verificar se o tenant está ativo (SUPERADMIN não tem tenant)
    if (user.tenant && !user.tenant.active) {
      res.status(401).json({
        success: false,
        message: 'Tenant inativo. Entre em contato com o suporte.'
      });
      return;
    }

    // Verificar senha
    const isPasswordValid = await bcrypt.compare(senha, user.senha);

    if (!isPasswordValid) {
      res.status(401).json({
        success: false,
        message: 'Credenciais inválidas'
      });
      return;
    }

    // Atualizar último login
    await prisma.user.update({
      where: { id: user.id },
      data: { ultimoLogin: new Date() }
    });

    // Gerar token com tenantId (SUPERADMIN tem tenantId undefined)
    const token = generateToken(user.id, user.email, user.role, user.tenantId || undefined);

    res.json({
      success: true,
      message: 'Login realizado com sucesso',
      data: {
        token,
        user: sanitizeUser(user)
      }
    });
  } catch (error) {
    console.error('Erro no login:', error);
    res.status(500).json({
      success: false,
      message: 'Erro interno do servidor'
    });
  }
};

// SSO usado somente pelo módulo embutido no Mega ou App Shell. A chamada é servidor-a-servidor;
// o segredo nunca chega ao navegador e o tenant é resolvido por slug controlado.
export const megaSso = async (req: Request, res: Response): Promise<void> => {
  try {
    let expected = process.env.RUPTUR_SSO_SECRET;
    if (!expected) {
      try {
        const fsMod = await import('fs');
        expected = fsMod.readFileSync(process.env.RUPTUR_SSO_SECRET_FILE || '/run/secrets/ruptur_chatwoot_bridge_token', 'utf8').trim();
      } catch (_) {}
    }
    if (!expected) {
      try {
        const fsMod = await import('fs');
        expected = fsMod.readFileSync('/run/secrets/ruptur_bridge_token', 'utf8').trim();
      } catch (_) {}
    }
    const presented = req.header('X-Ruptur-SSO-Secret');
    if (!expected || !presented || expected.length !== presented.length ||
        !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(presented))) {
      res.status(401).json({ success: false, message: 'SSO não autorizado' });
      return;
    }
    const { email, nome, tenantSlug = 'default', role = 'ADMIN' } = req.body || {};
    const cleanSlug = String(tenantSlug || 'default').trim().toLowerCase();
    if (typeof email !== 'string' || typeof nome !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[a-z0-9_-]{1,60}$/.test(cleanSlug)) {
      res.status(400).json({ success: false, message: 'Contexto SSO inválido' });
      return;
    }

    // Se o identificador enviado for 'default', 'ruptur' ou o UUID do Ruptur Master, unificar no tenant canônico
    const MASTER_TENANT_ID = '69bc1a56-27c8-4173-9aac-c7aba751b8bb';
    const isMasterIdentifier = cleanSlug === 'default' || cleanSlug === 'ruptur' || cleanSlug === MASTER_TENANT_ID;

    let tenant = isMasterIdentifier
      ? (await prisma.tenant.findUnique({ where: { id: MASTER_TENANT_ID } })) || (await prisma.tenant.findUnique({ where: { slug: 'ruptur' } }))
      : (await prisma.tenant.findUnique({ where: { id: cleanSlug } })) || (await prisma.tenant.findUnique({ where: { slug: cleanSlug } }));

    if (!tenant) {
      tenant = await prisma.tenant.create({
        data: {
          slug: cleanSlug,
          name: isMasterIdentifier ? 'Ruptur' : `Tenant ${cleanSlug}`,
          active: true
        }
      });
    }
    if (!tenant.active) {
      res.status(403).json({ success: false, message: 'Tenant do Mega inativo' });
      return;
    }

    // Garantir que o tenant possua TenantQuota configurada
    await prisma.tenantQuota.upsert({
      where: { tenantId: tenant.id },
      update: {},
      create: {
        tenantId: tenant.id,
        maxUsers: 50,
        maxContacts: 50000,
        maxCampaigns: 500,
        maxConnections: 50
      }
    });

    const normalizedEmail = email.toLowerCase().trim();
    const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    const isSuperAdmin = existingUser?.role === 'SUPERADMIN' || role === 'SUPERADMIN' || ['diegoizac@gmail.com', 'superadmin@ruptur.cloud'].includes(normalizedEmail);
    const safeRole = isSuperAdmin ? 'SUPERADMIN' : (['ADMIN', 'USER'].includes(role) ? role : 'USER');

    const user = await prisma.user.upsert({
      where: { email: normalizedEmail },
      update: { nome: nome.slice(0, 160), role: safeRole, tenantId: tenant.id, ativo: true, ultimoLogin: new Date() },
      create: { nome: nome.slice(0, 160), email: normalizedEmail, senha: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12), role: safeRole, tenantId: tenant.id, ativo: true, ultimoLogin: new Date() }
    });

    await prisma.userTenant.upsert({
      where: { userId_tenantId: { userId: user.id, tenantId: tenant.id } },
      update: { role: safeRole === 'SUPERADMIN' ? 'SUPERADMIN' : safeRole },
      create: { userId: user.id, tenantId: tenant.id, role: safeRole === 'SUPERADMIN' ? 'SUPERADMIN' : safeRole }
    });

    res.json({ success: true, data: { token: generateToken(user.id, user.email, user.role, tenant.id), user: sanitizeUser(user), tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name } } });
  } catch (error) {
    console.error('Erro no SSO do Mega:', error);
    res.status(500).json({ success: false, message: 'Erro interno no SSO' });
  }
};

export const register = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        message: 'Dados inválidos',
        errors: errors.array()
      });
      return;
    }

    const { nome, email, senha, role = 'USER' } = req.body;

    // Para usuários não-SUPERADMIN, é obrigatório ter tenantId
    if (!req.user || (req.user.role !== 'SUPERADMIN' && !req.user.tenantId)) {
      res.status(401).json({
        success: false,
        message: 'Acesso negado. Contexto de tenant necessário.'
      });
      return;
    }

    // Verificar se o email já está em uso
    const existingUser = await prisma.user.findUnique({
      where: { email }
    });

    if (existingUser) {
      res.status(400).json({
        success: false,
        message: 'E-mail já está em uso'
      });
      return;
    }

    // Hash da senha
    const hashedPassword = await bcrypt.hash(senha, 12);

    // Determinar tenantId baseado no usuário criador
    let tenantId: string | null = null;

    if (req.user.role === 'SUPERADMIN') {
      // SUPERADMIN pode especificar tenant ou criar usuário sem tenant (outro SUPERADMIN)
      tenantId = req.body.tenantId || null;
    } else {
      // Usuários normais só podem criar usuários no seu próprio tenant
      tenantId = req.user.tenantId || null;
    }

    // Criar usuário
    const user = await prisma.user.create({
      data: {
        nome,
        email,
        senha: hashedPassword,
        role,
        tenantId
      }
    });

    res.status(201).json({
      success: true,
      message: 'Usuário criado com sucesso',
      data: {
        user: sanitizeUser(user)
      }
    });
  } catch (error) {
    console.error('Erro no registro:', error);
    res.status(500).json({
      success: false,
      message: 'Erro interno do servidor'
    });
  }
};

export const getProfile = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Usuário não autenticado'
      });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: {
        tenant: {
          select: {
            id: true,
            slug: true,
            name: true,
            active: true
          }
        }
      }
    });

    if (!user) {
      res.status(404).json({
        success: false,
        message: 'Usuário não encontrado'
      });
      return;
    }

    res.json({
      success: true,
      data: {
        user: sanitizeUser(user),
        tenant: user.tenant
      }
    });
  } catch (error) {
    console.error('Erro ao buscar perfil:', error);
    res.status(500).json({
      success: false,
      message: 'Erro interno do servidor'
    });
  }
};

export const verifyToken = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: 'Token inválido'
      });
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const shouldRefresh = typeof req.user.tokenExp === 'number' && (req.user.tokenExp - nowSec) < 12 * 3600;
    const refreshedToken = shouldRefresh
      ? generateToken(req.user.id, req.user.email, req.user.role, req.user.tenantId)
      : undefined;

    res.json({
      success: true,
      message: 'Token válido',
      data: {
        user: req.user,
        ...(refreshedToken ? { refreshedToken } : {})
      }
    });
  } catch (error) {
    console.error('Erro ao verificar token:', error);
    res.status(500).json({
      success: false,
      message: 'Erro interno do servidor'
    });
  }
};
