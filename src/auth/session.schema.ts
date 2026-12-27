import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Une connexion en cours. Le jeton JWT porte son identifiant : l'effacer déconnecte l'appareil tout de suite. */
@Schema({ timestamps: true, versionKey: false })
export class Session {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId: Types.ObjectId;

  /** Appareil de confiance utilisé, s'il y en a un. */
  @Prop({ type: Types.ObjectId, default: null })
  deviceId: Types.ObjectId | null;

  @Prop({ default: '' })
  deviceName: string;

  @Prop({ type: String, default: 'web' })
  platform: string;

  @Prop({ default: '' })
  ip: string;

  @Prop({ type: Date, required: true })
  lastSeenAt: Date;

  @Prop({ type: Date, required: true })
  expiresAt: Date;
}

export type SessionDocument = HydratedDocument<Session>;
export const SessionSchema = SchemaFactory.createForClass(Session);
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** Appareil déjà vérifié par un code : il n'en redemande pas pendant 90 jours. */
@Schema({ timestamps: true, versionKey: false })
export class TrustedDevice {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ required: true })
  tokenHash: string;

  @Prop({ default: '' })
  name: string;

  @Prop({ type: Date, required: true })
  expiresAt: Date;
}

export type TrustedDeviceDocument = HydratedDocument<TrustedDevice>;
export const TrustedDeviceSchema = SchemaFactory.createForClass(TrustedDevice);
TrustedDeviceSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
