import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';

export interface AuditEntry {
  userId?: number | null;
  userEmail?: string | null;
  action: string;
  entity?: string | null;
  entityId?: string | null;
  method?: string | null;
  path?: string | null;
  statusCode?: number | null;
  ip?: string | null;
  details?: Prisma.InputJsonValue;
}

// Field names whose values must never be written to the audit trail.
const SECRET_FIELDS = /password|aadhaar|token|secret/i;

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}

  /** Records an entry. Never throws: an audit failure must not break the request. */
  async log(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({ data: { ...entry, details: entry.details ?? undefined } });
    } catch (err) {
      this.logger.error(`Could not write audit entry ${entry.action} ${entry.path ?? ''}: ${err}`);
    }
  }

  /** Request body summary for the trail: field names with secrets masked, long values cut. */
  static summarize(body: any): Prisma.InputJsonValue | undefined {
    if (!body || typeof body !== 'object') return undefined;
    if (Array.isArray(body)) return { items: body.length };
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(body)) {
      if (SECRET_FIELDS.test(k)) out[k] = '***';
      else if (Array.isArray(v)) out[k] = `[${v.length} items]`;
      else if (v && typeof v === 'object') out[k] = '{…}';
      else out[k] = typeof v === 'string' && v.length > 200 ? v.slice(0, 200) + '…' : v;
    }
    return out;
  }

  async list(params: { page?: number; pageSize?: number; userId?: number; entity?: string; action?: string }) {
    const where: Prisma.AuditLogWhereInput = {};
    if (params.userId) where.userId = params.userId;
    if (params.entity) where.entity = params.entity;
    if (params.action) where.action = params.action;
    const pageSize = Math.min(Math.max(params.pageSize || 50, 1), 200);
    const page = Math.max(params.page || 1, 1);
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where, orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
        include: { user: { select: { fullName: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }
}
