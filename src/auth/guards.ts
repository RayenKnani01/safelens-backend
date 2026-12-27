import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC, ROLES } from '../common/decorators';
import { Role } from '../common/role.enum';
import { isUsable, userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { SessionsService } from './sessions.service';

/** Global : toute route exige un JWT valide, sauf @Public(). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw this.denied();

    let payload: { sub: string; sid?: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw this.denied();
    }
    // Relit le compte et la session : un compte désactivé, un rôle modifié ou une déconnexion à distance s'applique immédiatement.
    const [user, session] = await Promise.all([this.users.findById(payload.sub), this.sessions.find(payload.sid, payload.sub)]);
    if (!user || !session || !isUsable(user)) throw this.denied();
    req.user = { id: String(user._id), role: user.role, siteIds: userSiteIds(user) };
    req.userDoc = user;
    req.sid = payload.sid;
    return true;
  }

  private denied() {
    return new UnauthorizedException('Identifiants invalides ou session expirée');
  }
}

/** Global : vérifie @Roles(...) après JwtAuthGuard. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, [ctx.getHandler(), ctx.getClass()]);
    if (!roles?.length) return true;
    const user = ctx.switchToHttp().getRequest().user;
    if (!user || !roles.includes(user.role)) throw new ForbiddenException('Accès refusé pour ce rôle');
    return true;
  }
}
