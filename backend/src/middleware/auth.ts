import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import { getJwtSecret } from '../utils/jwtSecret';

const prisma = new PrismaClient();

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    nome: string;
    role: string;
    tenantId?: string;
    tokenExp?: number;
  };
  tenantId?: string;
  tenant?: {
    id: string;
    slug: string;
    name: string;
    active: boolean;
  };
}

interface JWTPayload {
  userId: string;
  email: string;
  role: string;
  tenantId?: string;
  iat?: number;
  exp?: number;
}

const TENANT_DISCOVERY_PREFIXES = ['/api/auth/', '/api/tenants', '/api/user-tenants'];

export const authMiddleware = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const token = req.header('Authorization')?.replace(/^Bearer\s+/i, '').trim();

    if (!token) {
      res.status(401).json({
        success: false,
        code: 'AUTH_TOKEN_MISSING',
        message: 'Token de acesso não fornecido'
      });
      return;
    }

    let jwtSecret: string;
    try {
      jwtSecret = getJwtSecret();
    } catch {
      console.error('JWT_SECRET não configurado!');
      res.status(500).json({
        success: false,
        message: 'Erro de configuração do servidor'
      });
      return;
    }

    const decoded = jwt.verify(token, jwtSecret) as JWTPayload;

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId }
    });

    if (!user || !user.ativo) {
      res.status(401).json({
        success: false,
        code: 'AUTH_USER_INACTIVE',
        message: 'Usuário não encontrado ou inativo'
      });
      return;
    }

    req.user = {
      id: user.id,
      email: user.email,
      nome: user.nome,
      role: user.role,
      tenantId: decoded.tenantId,
      tokenExp: decoded.exp
    };

    const headerTenantId = user.role === 'SUPERADMIN' ? req.header('X-Tenant-Id')?.trim() : undefined;
    let effectiveTenantId = headerTenantId || decoded.tenantId;
    req.tenantId = effectiveTenantId;

    if (effectiveTenantId) {
      const tenant = await prisma.tenant.findUnique({
        where: {
          id: effectiveTenantId,
          active: true
        },
        select: {
          id: true,
          slug: true,
          name: true,
          active: true
        }
      });

      if (!tenant) {
        if (user.role === 'SUPERADMIN' && headerTenantId) {
          const requestPath = req.originalUrl || req.url || '';
          const isDiscoveryRoute = TENANT_DISCOVERY_PREFIXES.some(prefix => requestPath.startsWith(prefix));
          if (isDiscoveryRoute) {
            // Let identity and tenant discovery routes recover from stale localStorage tenant IDs.
            effectiveTenantId = decoded.tenantId;
            req.tenantId = effectiveTenantId;
            if (effectiveTenantId) {
              const fallbackTenant = await prisma.tenant.findUnique({
                where: { id: effectiveTenantId, active: true },
                select: { id: true, slug: true, name: true, active: true }
              });
              if (fallbackTenant) req.tenant = fallbackTenant;
            }
            next();
            return;
          }
          res.status(400).json({
            success: false,
            code: 'INVALID_TENANT_CONTEXT',
            message: 'Tenant selecionado inválido ou inativo'
          });
          return;
        }

        res.status(401).json({
          success: false,
          code: 'AUTH_TENANT_INACTIVE',
          message: 'Tenant do usuário não encontrado ou inativo'
        });
        return;
      }

      req.tenant = tenant;
    }

    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.status(401).json({
        success: false,
        code: 'AUTH_TOKEN_EXPIRED',
        message: 'Token expirado'
      });
      return;
    }

    if (error instanceof jwt.JsonWebTokenError) {
      res.status(401).json({
        success: false,
        code: 'AUTH_TOKEN_INVALID',
        message: 'Token inválido'
      });
      return;
    }

    console.error('Erro no middleware de autenticação:', error);
    res.status(500).json({
      success: false,
      message: 'Erro interno do servidor'
    });
  }
};

export const adminMiddleware = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({
      success: false,
      message: 'Usuário não autenticado'
    });
    return;
  }

  if (req.user.role !== 'ADMIN') {
    res.status(403).json({
      success: false,
      message: 'Acesso negado. Permissão de administrador necessária.'
    });
    return;
  }

  next();
};
