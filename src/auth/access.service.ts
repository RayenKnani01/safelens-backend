import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthUser } from '../common/decorators';
import { isUsable, UserDocument, userSiteIds } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { SessionsService } from './sessions.service';

/** À qui appartient ce jeton ? Même règle pour l'API et pour la liaison en direct. */
@Injectable()
export class AccessService {
  constructor(private readonly jwt: JwtService, private readonly users: UsersService, private readonly sessions: SessionsService) {}

  /** Null si le jeton, la session ou le compte n'est plus valable. */
  async identify(token: string): Promise<{ user: AuthUser; doc: UserDocument; sid: string | undefined } | null> {
    let payload: { sub: string; sid?: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      return null;
    }
    // Relit le compte et la session : un compte désactivé, un rôle modifié ou une déconnexion à distance s'applique immédiatement.
    const [doc, session] = await Promise.all([this.users.findById(payload.sub), this.sessions.find(payload.sid, payload.sub)]);
    if (!doc || !session || !isUsable(doc)) return null;
    return { user: { id: String(doc._id), role: doc.role, siteIds: userSiteIds(doc) }, doc, sid: payload.sid };
  }
}
