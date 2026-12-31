import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuthUser } from '../common/decorators';
import { Role } from '../common/role.enum';
import { UpdateUserDto } from './dto/user.dto';
import { AccountStatus, UserDocument, userSiteIds } from './user.schema';
import { UsersService } from './users.service';

/** Rôles que chacun peut gérer et donner : toujours en dessous du sien, sauf l'administrateur. */
const BELOW: Partial<Record<Role, Role[]>> = {
  [Role.Admin]: Object.values(Role),
  [Role.HseManager]: [Role.Inspector, Role.Supervisor, Role.Viewer],
  [Role.Supervisor]: [Role.Inspector],
};
export const MANAGERS = Object.keys(BELOW) as Role[];

/** Ce que la personne connectée peut faire sur un compte ; l'écran n'affiche que ces boutons. */
export interface AccountRights {
  edit: boolean;
  email: boolean;
  disable: boolean;
  remove: boolean;
  totp: boolean;
}

const NOT_YOURS = 'Vous ne gérez pas ce compte.';

/** Qui gère quel compte. Un superviseur : les inspecteurs de ses sites (de tous, s'il n'est affecté à aucun). */
@Injectable()
export class UserRightsService {
  constructor(private readonly users: UsersService) {}

  roles(actor: AuthUser): Role[] {
    return BELOW[actor.role] ?? [];
  }

  /** Sites que cette personne peut donner ; null = tous. */
  sites(actor: AuthUser): string[] | null {
    return actor.role === Role.Supervisor && actor.siteIds?.length ? actor.siteIds : null;
  }

  sees(actor: AuthUser, u: UserDocument): boolean {
    if (actor.role === Role.Admin) return true;
    if (String(u._id) === actor.id || !this.roles(actor).includes(u.role)) return false;
    const own = this.sites(actor), theirs = userSiteIds(u);
    // Une demande n'a pas encore de site, un inspecteur sans site n'est à personne : le superviseur peut les prendre chez lui.
    return !own || !theirs.length || theirs.some((s) => own.includes(s));
  }

  /** Toute la vie de ce compte se passe sur les sites du superviseur : sinon, l'éteindre gênerait un collègue. */
  private onlyMine(actor: AuthUser, u: UserDocument): boolean {
    const own = this.sites(actor), theirs = userSiteIds(u);
    return !own || (theirs.length > 0 && theirs.every((s) => own.includes(s)));
  }

  of(actor: AuthUser, u: UserDocument): AccountRights {
    const admin = actor.role === Role.Admin, self = String(u._id) === actor.id;
    if (!this.sees(actor, u)) return { edit: false, email: false, disable: false, remove: false, totp: false };
    const waiting = [AccountStatus.Invited, AccountStatus.Rejected].includes(u.status);
    return {
      edit: true, email: admin && !self, disable: !self && this.onlyMine(actor, u), totp: admin,
      remove: !self && (admin || actor.role === Role.HseManager || (waiting && this.onlyMine(actor, u))),
    };
  }

  /** Le compte, si la personne connectée le gère. */
  async target(actor: AuthUser, id: string, right: keyof AccountRights = 'edit'): Promise<UserDocument> {
    const u = await this.users.get(id);
    const can = this.of(actor, u);
    if (!can.edit) throw new ForbiddenException(NOT_YOURS);
    if (!can[right] && String(u._id) !== actor.id) { // sur soi-même, chaque service explique pourquoi
      throw new ForbiddenException(right === 'disable' ? 'Cette personne travaille aussi sur d’autres sites : demandez au responsable HSE.' : 'Demandez à l’administrateur ou au responsable HSE.');
    }
    return u;
  }

  /** Rôle et sites donnés à une nouvelle personne. */
  checkGrant(actor: AuthUser, role: Role, siteIds: string[] | undefined): void {
    if (!this.roles(actor).includes(role)) throw new ForbiddenException('Vous ne pouvez pas donner ce rôle.');
    const own = this.sites(actor);
    if (!own) return;
    if (!siteIds?.length) throw new ForbiddenException('Choisissez au moins un de vos sites.');
    if (siteIds.some((s) => !own.includes(s))) throw new ForbiddenException('Vous ne pouvez donner que vos sites.');
  }

  /** Modification : un superviseur ajoute ou retire seulement ses propres sites. */
  async checkUpdate(actor: AuthUser, id: string, dto: UpdateUserDto): Promise<void> {
    if (actor.role === Role.Admin) return;
    const u = await this.target(actor, id);
    if (dto.email !== undefined && dto.email.trim().toLowerCase() !== u.email) throw new ForbiddenException('Seul l’administrateur change une adresse.');
    if (dto.isActive !== undefined && dto.isActive !== u.isActive) await this.target(actor, id, 'disable');
    if (dto.role !== undefined && !this.roles(actor).includes(dto.role)) throw new ForbiddenException('Vous ne pouvez pas donner ce rôle.');
    const own = this.sites(actor), wanted = dto.siteIds ?? (dto.siteId ? [dto.siteId] : undefined);
    if (!own || !wanted) return;
    const had = userSiteIds(u);
    const moved = [...wanted.filter((s) => !had.includes(s)), ...had.filter((s) => !wanted.includes(s))];
    if (moved.some((s) => !own.includes(s))) throw new ForbiddenException('Vous ne pouvez ajouter ou retirer que vos sites.');
  }
}
