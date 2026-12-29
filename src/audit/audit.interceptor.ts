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

/** Noms lisibles des actions de compte ; le détail ne contient jamais ni code ni mot de passe. */
const AUTH_ACTIONS: Record<string, string> = {
  '/auth/login': 'auth.login',
  '/auth/login/verify': 'auth.login',
  '/auth/register': 'auth.register',
  '/auth/register/verify': 'auth.register_verified',
  '/auth/password/forgot': 'auth.password_forgot',
  '/auth/password/reset': 'auth.password_reset',
  '/auth/invitation/accept': 'auth.invitation_accepted',
  '/auth/me': 'auth.profile',
  '/auth/me/photo': 'auth.photo',
  '/auth/me/password': 'auth.password',
  '/auth/me/email/verify': 'auth.email',
  '/auth/me/totp/enable': 'auth.totp_enabled',
  '/auth/me/totp/disable': 'auth.totp_disabled',
  '/auth/me/sessions': 'auth.logout_others',
  '/auth/me/sessions/:sid': 'auth.logout_device',
  '/auth/logout': 'auth.logout',
};
/** Étapes intermédiaires, sans intérêt dans le journal. */
const AUTH_SILENT = new Set(['/auth/codes/resend', '/auth/me/email', '/auth/me/totp/setup']);
/** Routes publiques où l'adresse saisie est utile à l'enquête. */
const WITH_EMAIL = new Set(['/auth/login', '/auth/register', '/auth/password/forgot', '/auth/invitation/accept']);

/**
 * Journal d'audit : chaque requête qui modifie des données (POST, PATCH, PUT, DELETE) est tracée,
 * qu'elle réussisse ou échoue. Les connexions sont tracées sans le mot de passe.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  private authAction(route: string, status: number, result: unknown): string | null {
    const name = AUTH_ACTIONS[route];
    if (!name) return null;
    if (status >= 400) return `${name}_failed`;
    return (result as { otpRequired?: boolean } | undefined)?.otpRequired ? 'auth.code_sent' : name;
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request & { user?: { id: string; role: string } }>();
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return next.handle();
    const route: string = (req.route?.path as string | undefined) ?? req.path;
    // Lecture seule malgré le POST, ou bruit sans valeur d'audit.
    if (/notifications|\/read$|ai-draft$|\/embed$|\/position$/.test(route) && !/accept/.test(route)) return next.handle();
    if (AUTH_SILENT.has(route)) return next.handle();

    const write = (status: number, result?: unknown) => {
      const { action, entity } = describe(req.method, route);
      const user = req.user;
      const body = req.body as Record<string, unknown> | undefined;
      void this.audit.record({
        userId: user?.id ? (user.id as any) : null,
        role: user?.role ?? '',
        action: this.authAction(route, status, result) ?? action,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        entity,
        entityId: String((req.params as Record<string, string>)?.id ?? ''),
        status,
        ip: req.ip ?? '',
        details: WITH_EMAIL.has(route) && typeof body?.email === 'string' ? { email: body.email.slice(0, 120) } : {},
        body: route.startsWith('/auth/') ? undefined : body,
      });
    };
    const res = ctx.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      tap({
        next: (result) => write(res.statusCode || 200, result),
        error: (e: { status?: number; getStatus?: () => number }) => write(e?.getStatus?.() ?? e?.status ?? 500),
      }),
    );
  }
}
