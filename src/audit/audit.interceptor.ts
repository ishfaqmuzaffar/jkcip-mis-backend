import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap, catchError, throwError } from 'rxjs';
import { AuditService } from './audit.service';

const ACTIONS: Record<string, string> = { POST: 'CREATE', PUT: 'UPDATE', PATCH: 'UPDATE', DELETE: 'DELETE' };

// POST endpoints that are not creations, named by what they do.
const SPECIAL: [RegExp, string][] = [
  [/\/auth\/change-password$/, 'PASSWORD_CHANGE'],
  [/\/reset-password$/, 'PASSWORD_RESET'],
  [/\/transition$/, 'WORKFLOW'],
  [/\/bulk-import$/, 'IMPORT'],
  [/\/portal-sync\/run$/, 'SYNC_START'],
  [/\/check-duplicate$/, ''], // a read, not worth auditing
];

/**
 * Writes an audit entry for every change (POST/PUT/PATCH/DELETE) and every
 * data export, whether it succeeds or fails. Sign-in is audited by AuthService
 * itself, since it needs the outcome and the attempted email.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const res = context.switchToHttp().getResponse();
    const method: string = req.method;
    const path: string = (req.originalUrl || req.url || '').split('?')[0];
    const isExport = method === 'GET' && /\/export(\/|$)/.test(path);
    const special = method === 'POST' ? SPECIAL.find(([rx]) => rx.test(path)) : undefined;
    const action = isExport ? 'EXPORT' : special ? special[1] : ACTIONS[method];
    if (!action || /\/auth\/login$/.test(path)) return next.handle();

    const segments = path.replace(/^\/api\//, '').split('/').filter(Boolean);
    const entity = segments[0] ?? null;
    const entityId = segments.find((s) => /^\d+$/.test(s)) ?? null;
    const write = (statusCode: number, extra?: Record<string, any>) =>
      this.audit.log({
        userId: req.user?.userId ?? null,
        userEmail: req.user?.email ?? null,
        action, entity, entityId, method, path, statusCode,
        ip: req.ip ?? null,
        details: { ...(AuditService.summarize(req.body) as object ?? {}), ...(extra ?? {}) },
      });

    return next.handle().pipe(
      tap(() => void write(res.statusCode)),
      catchError((err) => {
        void write(err?.status ?? 500, { error: String(err?.message ?? err).slice(0, 300) });
        return throwError(() => err);
      }),
    );
  }
}
