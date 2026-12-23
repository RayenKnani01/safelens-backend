import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { Role } from '../common/role.enum';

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
}

/** Sites d'un utilisateur ; un compte créé avant cette fonction n'a que `siteId`. */
export function userSiteIds(u: Pick<User, 'siteId' | 'siteIds'>): string[] {
  if (u.siteIds?.length) return u.siteIds.map(String);
  return u.siteId ? [String(u.siteId)] : [];
}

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
  };
}
