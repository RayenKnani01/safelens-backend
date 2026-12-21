import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Trace d'une action qui modifie des données (qui, quoi, quand, résultat). Jamais de mot de passe ni de fichier. */
@Schema({ collection: 'audit_log', versionKey: false })
export class AuditEntry {
  @Prop({ type: Date, required: true, index: true })
  at: Date;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  userId: Types.ObjectId | null;

  @Prop({ default: '' })
  role: string;

  /** Libellé de l'action, ex. « incident.transition », « action.verify ». */
  @Prop({ required: true, index: true })
  action: string;

  @Prop({ default: '' })
  method: string;

  @Prop({ default: '' })
  path: string;

  /** Type et identifiant de l'objet touché. */
  @Prop({ default: '' })
  entity: string;

  @Prop({ default: '' })
  entityId: string;

  /** Détails sûrs (statut visé, décision…), jamais le corps complet. */
  @Prop({ type: Object, default: {} })
  details: Record<string, unknown>;

  @Prop({ type: Number, default: 200 })
  status: number;

  @Prop({ default: '' })
  ip: string;
}

export type AuditDocument = HydratedDocument<AuditEntry>;
export const AuditSchema = SchemaFactory.createForClass(AuditEntry);
AuditSchema.index({ at: -1 });
