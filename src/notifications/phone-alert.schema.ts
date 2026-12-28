import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Alertes sur le téléphone d'un utilisateur, par l'application gratuite ntfy. */
@Schema({ timestamps: true })
export class PhoneAlert {
  @Prop({ type: Types.ObjectId, required: true, unique: true })
  userId: Types.ObjectId;

  /** Nom du canal, tiré au hasard : qui le connaît reçoit les alertes. Montré à son seul propriétaire. */
  @Prop({ required: true })
  topic: string;

  @Prop({ default: true })
  enabled: boolean;
}

export type PhoneAlertDocument = HydratedDocument<PhoneAlert>;
export const PhoneAlertSchema = SchemaFactory.createForClass(PhoneAlert);
