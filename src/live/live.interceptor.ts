import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { LiveHub, LiveTopic } from './live.hub';

/** Une page montre souvent plusieurs choses : créer une action change aussi son incident, et la page du site. */
const ALSO: Record<string, LiveTopic[]> = {
  incidents: ['incidents', 'actions', 'sites'],
  actions: ['actions', 'incidents', 'sites'],
  inspections: ['inspections', 'incidents', 'sites'],
  permits: ['permits', 'sites'],
  ppe: ['ppe', 'sites'],
  handovers: ['handovers'],
  sites: ['sites', 'incidents', 'permits', 'emergencies'],
  users: ['users', 'sites'],
  emergencies: ['emergencies', 'sites'],
  settings: ['settings', 'users', 'weather'],
  weather: ['weather'],
};

/** Sujets touchés par une requête qui a modifié des données ; `mine` : seuls les autres appareils de la personne sont concernés. */
export function topicsOf(method: string, route: string): { topics: LiveTopic[]; mine: boolean } | null {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) return null;
  const [first = '', second = ''] = route.split('/').filter(Boolean);
  if (first === 'notifications') return { topics: ['notifications'], mine: true };
  if (first === 'auth') return second === 'me' ? { topics: ['me'], mine: true } : route.startsWith('/auth/register') || route.startsWith('/auth/invitation') ? { topics: ['users'], mine: false } : null;
  return ALSO[first] ? { topics: ALSO[first], mine: false } : null;
}

/** Après chaque modification réussie, les appareils connectés savent quoi relire. */
@Injectable()
export class LiveInterceptor implements NestInterceptor {
  constructor(private readonly live: LiveHub) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request & { user?: { id: string } }>();
    const t = topicsOf(req.method, (req.route?.path as string | undefined) ?? req.path);
    if (!t) return next.handle();
    return next.handle().pipe(tap({ next: () => this.live.changed(t.topics, t.mine ? [req.user?.id ?? ''] : undefined) }));
  }
}
