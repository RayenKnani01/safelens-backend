import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Role } from './role.enum';

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';

/** Route accessible sans jeton. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Restreint la route à ces rôles. Ex. : @Roles(Role.Admin) */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

export interface AuthUser {
  id: string;
  role: Role;
  /** Sites où il travaille (filtre « mes sites »). */
  siteIds?: string[];
}

/** Utilisateur du jeton JWT courant. */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user,
);
