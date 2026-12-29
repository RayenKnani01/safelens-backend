import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Un téléphone relié à un compte : l'abonnement donné par la page « Alertes » de DerrickSafe. */
@Schema({ timestamps: true })
export class PushDevice {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId: Types.ObjectId;

  /** Adresse chez Apple, Google, Mozilla ou Microsoft. Secrète : jamais renvoyée par l'API. */
  @Prop({ required: true, unique: true })
  endpoint: string;

  /** Clés du téléphone : lui seul peut lire les messages. */
  @Prop({ required: true })
  p256dh: string;

  @Prop({ required: true })
  auth: string;

  @Prop({ default: '' })
  name: string;

  /** Le service du téléphone a fermé cet abonnement (icône supprimée, alertes refusées) : il faut le relier à nouveau. */
  @Prop({ type: Date, default: null })
  goneAt: Date | null;

  createdAt?: Date;
}

export type PushDeviceDocument = HydratedDocument<PushDevice>;
export const PushDeviceSchema = SchemaFactory.createForClass(PushDevice);

/** Clés de ce serveur pour les services d'Apple, Google… (norme VAPID). Un seul document, créé au premier usage. */
@Schema({ versionKey: false })
export class PushKeys {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  publicKey: string;

  @Prop({ required: true })
  privateKey: string;
}

export const PushKeysSchema = SchemaFactory.createForClass(PushKeys);
