import { AuthUser } from './decorators';
import { Role } from './role.enum';

/** Décide pour ce site : le responsable HSE partout ; un superviseur, sur ses sites (partout s'il n'est affecté à aucun). */
export const decidesOn = (user: AuthUser, siteId: unknown): boolean =>
  user.role === Role.HseManager || (user.role === Role.Supervisor && (!user.siteIds?.length || user.siteIds.includes(String(siteId))));
