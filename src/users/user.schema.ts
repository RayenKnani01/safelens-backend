import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { Role } from '../common/role.enum';

/** Où en est le compte. Seul « active » peut se connecter ; `isActive` reste l'interrupteur de l'administrateur. */
export enum AccountStatus {
  Active = 'active',
  /** Adresse vérifiée, attend la décision d'un administrateur. */
  Pending = 'pending',
  /** Invité, n'a pas encore choisi son mot de passe. */
  Invited = 'invited',
  Rejected = 'rejected',
  /** Compte supprimé : plus d'adresse ni d'accès, mais le nom reste dans les rapports déjà signés. */
  Deleted = 'deleted',
}

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, trim: true })
  fullName: string;

  @Prop({ required: true, unique: true, lowercase: true, trim: true, index: true })
  email: string;

  @Prop({ required: true, select: true })
  passwordHash: string;

  @Prop({ type: String, enum: Role, default: Role.Inspector })
  role: Role;

  @Prop({ type: Types.ObjectId, ref: 'Site', default: null })
  siteId: Types.ObjectId | null;

  /** Sites où l'employé travaille (vide = aucun choix fait). `siteId` reste le premier, pour les anciens comptes. */
  @Prop({ type: [{ type: Types.ObjectId, ref: 'Site' }], default: [] })
  siteIds: Types.ObjectId[];

  @Prop({ default: 'fr', enum: ['fr', 'ar', 'en'] })
  language: string;

  @Prop({ default: true })
  isActive: boolean;

  /** Les comptes créés avant cette fonction sont actifs. */
  @Prop({ type: String, enum: AccountStatus, default: AccountStatus.Active, index: true })
  status: AccountStatus;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;

  @Prop({ type: Date, default: null })
  emailVerifiedAt: Date | null;

  /** Message laissé avec la demande de compte. */
  @Prop({ default: '' })
  requestNote: string;

  @Prop({ type: Date, default: null })
  lastLoginAt: Date | null;

  /** Secret de l'application d'authentification, chiffré. Actif seulement si `totpEnabledAt` est rempli. */
  @Prop({ default: '' })
  totpSecret: string;

  @Prop({ type: Date, default: null })
  totpEnabledAt: Date | null;

  /** Dernier pas de temps accepté : un code ne sert qu'une fois. */
  @Prop({ type: Number, default: 0 })
  totpLastStep: number;

  /** Empreintes des codes de secours restants. */
  @Prop({ type: [String], default: [] })
  recoveryHashes: string[];

  /** Photo de profil dans le stockage ; vide = initiales. */
  @Prop({ default: '' })
  photoKey: string;
}

export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);

/** Forme publique d'un utilisateur (jamais le hash du mot de passe). */
export interface UserResponse {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  siteId: string | null;
  siteIds: string[];
  language: string;
  isActive: boolean;
  status: AccountStatus;
  emailVerified: boolean;
  /** Application d'authentification activée. */
  totpEnabled: boolean;
  /** Chemin de la photo de profil, différent à chaque nouvelle photo ; null = initiales. */
  photo: string | null;
}

/** Vue de l'administrateur. */
export interface AdminUserResponse extends UserResponse {
  requestNote: string;
  createdAt: Date | null;
  lastLoginAt: Date | null;
  /** Fin du blocage après trop d'essais, sinon null. */
  lockedUntil: Date | null;
}

export const isUsable = (u: Pick<User, 'isActive' | 'status'>) => u.isActive !== false && (u.status ?? AccountStatus.Active) === AccountStatus.Active;

/** Sites d'un utilisateur ; un compte créé avant cette fonction n'a que `siteId`. */
export function userSiteIds(u: Pick<User, 'siteId' | 'siteIds'>): string[] {
  if (u.siteIds?.length) return u.siteIds.map(String);
  return u.siteId ? [String(u.siteId)] : [];
}

/** Change avec la photo : un téléphone peut donc garder la sienne sans redemander. */
export const photoVersion = (key: string) => key.split('/').pop()!.slice(0, 8);

export const photoPath = (u: Pick<UserDocument, '_id' | 'photoKey'>): string | null =>
  u.photoKey ? `/users/${String(u._id)}/photo?v=${photoVersion(u.photoKey)}` : null;

export function toUserResponse(u: UserDocument): UserResponse {
  return {
    id: String(u._id),
    fullName: u.fullName,
    email: u.email,
    role: u.role,
    siteId: u.siteId ? String(u.siteId) : null,
    siteIds: userSiteIds(u),
    language: u.language,
    isActive: u.isActive,
    status: u.status ?? AccountStatus.Active,
    emailVerified: !!u.emailVerifiedAt,
    totpEnabled: !!u.totpEnabledAt,
    photo: photoPath(u),
  };
}

export function toAdminResponse(u: UserDocument, lockedUntil: Date | null = null): AdminUserResponse {
  return {
    ...toUserResponse(u),
    requestNote: u.requestNote ?? '',
    createdAt: (u as unknown as { createdAt?: Date }).createdAt ?? null,
    lastLoginAt: u.lastLoginAt ?? null,
    lockedUntil,
  };
}
