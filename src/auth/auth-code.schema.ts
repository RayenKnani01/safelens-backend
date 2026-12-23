import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type CodeKind = 'signup' | 'login' | 'reset' | 'email' | 'invite';

/** Code à usage unique en attente. Seule son empreinte est gardée ; MongoDB efface le document à l'expiration. */
@Schema({ timestamps: true, versionKey: false })
export class AuthCode {
  @Prop({ type: String, required: true })
  kind: CodeKind;

  @Prop({ required: true, index: true })
  email: string;

  /** Vide pour un leurre (adresse inconnue) : la réponse est la même, mais aucun code n'est bon. */
  @Prop({ type: Types.ObjectId, default: null, index: true })
  userId: Types.ObjectId | null;

  @Prop({ default: '' })
  codeHash: string;

  @Prop({ default: 0 })
  attempts: number;

  @Prop({ default: 1 })
  sends: number;

  @Prop({ type: Date, required: true })
  sentAt: Date;

  @Prop({ type: Date, required: true })
  expiresAt: Date;

  @Prop({ type: Date, default: null })
  usedAt: Date | null;

  /** Demande d'inscription en attente, ou méthode de connexion. Jamais de mot de passe en clair. */
  @Prop({ type: Object, default: {} })
  data: Record<string, any>;
}

export type AuthCodeDocument = HydratedDocument<AuthCode>;
export const AuthCodeSchema = SchemaFactory.createForClass(AuthCode);
AuthCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
