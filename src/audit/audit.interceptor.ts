import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { AuditService } from './audit.service';

/** Nom lisible d'une action à partir de la route : « POST /incidents/:id/transitions » → incident.transition. */
export function describe(method: string, route: string): { action: string; entity: string } {
  const parts = route.split('/').filter((p) => p && !p.startsWith(':'));
  const singular = (s: string) => (s.endsWith('ies') ? `${s.slice(0, -3)}y` : s.endsWith('s') ? s.slice(0, -1) : s);
  const entity = singular(parts[0] ?? 'app');
  const verb = parts.length > 1 ? singular(parts[parts.length - 1]) : ({ POST: 'create', PATCH: 'update', PUT: 'update', DELETE: 'delete' } as Record<string, string>)[method] ?? method.toLowerCase();
  return { action: `${entity}.${verb.replace(/-/g, '_')}`, entity };
}

/**
 * Journal d'audit : chaque requête qui modifie des données (POST, PATCH, PUT, DELETE) est tracée,
 * qu'elle réussisse ou échoue. Les connexions sont tracées sans le mot de passe.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request & { user?: { id: string; role: string } }>();
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return next.handle();
    const route: string = (req.route?.path as string | undefined) ?? req.path;
    // Lecture seule malgré le POST, ou bruit sans valeur d'audit.
    if (/notifications|\/read$|ai-draft$|\/embed$/.test(route) && !/accept/.test(route)) return next.handle();

    const write = (status: number) => {
      const { action, entity } = describe(req.method, route);
      const user = req.user;
      const body = req.body as Record<string, unknown> | undefined;
      void this.audit.record({
        userId: user?.id ? (user.id as any) : null,
        role: user?.role ?? '',
        action: route === '/auth/login' ? (status < 400 ? 'auth.login' : 'auth.login_failed') : action,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        entity,
        entityId: String((req.params as Record<string, string>)?.id ?? ''),
        status,
        ip: req.ip ?? '',
        details: route === '/auth/login' && typeof body?.email === 'string' ? { email: body.email } : {},
        body: route === '/auth/login' ? undefined : body,
      });
    };
    const res = ctx.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      tap({
        next: () => write(res.statusCode || 200),
        error: (e: { status?: number; getStatus?: () => number }) => write(e?.getStatus?.() ?? e?.status ?? 500),
      }),
    );
  }
}
