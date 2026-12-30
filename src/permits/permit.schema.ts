import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { PermitType } from './permit.catalog';

export enum PermitStatus {
  /** Attend le superviseur. */
  Requested = 'requested',
  /** Signé par le superviseur, attend le responsable HSE. */
  HseReview = 'hse_review',
  Approved = 'approved',
  Active = 'active',
  Suspended = 'suspended',
  /** Heure de fin dépassée. Travail commencé : la zone reste à rendre. */
  Expired = 'expired',
  /** Rendu par le responsable des travaux, à vérifier par le superviseur. */
  HandedBack = 'handed_back',
  Closed = 'closed',
  Rejected = 'rejected',
  Cancelled = 'cancelled',
}

@Schema({ _id: false })
export class PermitCheck {
  @Prop({ required: true }) key: string;
  @Prop({ required: true }) text: string;
  @Prop({ default: true }) critical: boolean;
  /** ok = fait, na = sans objet, vide = pas encore répondu */
  @Prop({ type: String, enum: ['', 'ok', 'na'], default: '' }) value: string;
  @Prop({ default: '' }) comment: string;
}

@Schema({ _id: false })
export class GasTest {
  @Prop({ required: true }) o2: number;
  @Prop({ required: true }) lel: number;
  @Prop({ required: true }) h2s: number;
  @Prop({ required: true }) co: number;
  @Prop({ required: true }) ok: boolean;
  @Prop({ type: [String], default: [] }) problems: string[];
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ type: Types.ObjectId, required: true }) by: Types.ObjectId;
}

/** Qui a fait quoi et quand : signatures, suspensions, restitution. `by` est vide quand c'est automatique. */
@Schema({ _id: false })
export class PermitEvent {
  @Prop({ required: true }) event: string;
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ type: Types.ObjectId, default: null }) by: Types.ObjectId | null;
  @Prop({ default: '' }) comment: string;
}

@Schema({ _id: true })
export class PermitPhoto {
  _id: Types.ObjectId;
  @Prop({ type: String, enum: ['before', 'after'], required: true }) stage: 'before' | 'after';
  @Prop({ required: true }) objectKey: string;
  @Prop({ required: true }) mimeType: string;
  @Prop({ required: true }) size: number;
  @Prop({ type: Types.ObjectId, required: true }) by: Types.ObjectId;
  @Prop({ type: Date, default: () => new Date() }) createdAt: Date;
}
export const PermitPhotoSchema = SchemaFactory.createForClass(PermitPhoto);

/** Autorisation écrite de faire un travail dangereux, à un endroit et pendant un temps donnés. */
@Schema({ timestamps: true, collection: 'permits', optimisticConcurrency: true })
export class Permit {
  @Prop({ required: true, unique: true }) reference: string;
  @Prop({ type: String, enum: PermitType, required: true }) type: PermitType;
  @Prop({ required: true, trim: true }) title: string;
  @Prop({ default: '' }) description: string;
  @Prop({ type: Types.ObjectId, required: true, index: true }) siteId: Types.ObjectId;
  @Prop({ required: true, trim: true }) place: string;
  /** Zone du site, si elle a été choisie ; `place` donne l'équipement. */
  @Prop({ type: Types.ObjectId, default: null }) zoneId: Types.ObjectId | null;
  @Prop({ type: Date, required: true }) startAt: Date;
  @Prop({ type: Date, required: true, index: true }) endAt: Date;
  @Prop({ type: Types.ObjectId, required: true, index: true }) requesterId: Types.ObjectId;
  /** Responsable des travaux : il commence, suspend et rend le permis. */
  @Prop({ type: Types.ObjectId, required: true, index: true }) holderId: Types.ObjectId;
  /** Entreprise extérieure, le cas échéant. */
  @Prop({ default: '' }) company: string;
  @Prop({ type: [String], default: [] }) workers: string[];
  @Prop({ default: '' }) isolations: string;

  @Prop({ type: String, enum: PermitStatus, default: PermitStatus.Requested, index: true }) status: PermitStatus;
  /** Copie des règles au moment de la demande : elles peuvent changer ensuite. */
  @Prop({ type: [PermitCheck], default: [] }) checks: PermitCheck[];
  @Prop({ type: [PermitCheck], default: [] }) closing: PermitCheck[];
  @Prop({ type: [GasTest], default: [] }) gasTests: GasTest[];
  @Prop({ type: [PermitEvent], default: [] }) events: PermitEvent[];
  @Prop({ type: [PermitPhotoSchema], default: [] }) photos: PermitPhoto[];

  @Prop({ type: Types.ObjectId, default: null }) supervisorId: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId, default: null }) hseId: Types.ObjectId | null;
  @Prop({ type: Date, default: null }) startedAt: Date | null;
  @Prop({ type: Date, default: null }) suspendedAt: Date | null;
  @Prop({ type: Date, default: null }) closedAt: Date | null;
  @Prop({ type: Date, default: null }) remindedAt: Date | null;
  /** Identifiant donné par le téléphone : un envoi répété ne crée pas deux permis. */
  @Prop({ type: String, default: null }) clientUuid: string | null;
}

export type PermitDocument = HydratedDocument<Permit>;
export const PermitSchema = SchemaFactory.createForClass(Permit);
PermitSchema.index({ siteId: 1, startAt: 1, endAt: 1 });
PermitSchema.index({ clientUuid: 1 }, { unique: true, partialFilterExpression: { clientUuid: { $type: 'string' } } });
