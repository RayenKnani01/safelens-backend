import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { PPE_KEYS, PpeKey } from './ppe.catalog';

export type MoveKind = 'received' | 'given' | 'returned' | 'counted';

/** Mouvement de stock, écrit en même temps que la quantité : les deux ne peuvent pas se contredire. */
@Schema({ _id: false })
export class PpeMove {
  @Prop({ type: String, required: true }) kind: MoveKind;
  @Prop({ required: true }) delta: number;
  @Prop({ required: true }) at: Date;
  @Prop({ type: Types.ObjectId, default: null }) by: Types.ObjectId | null;
  /** Personne qui a reçu ou rendu l'EPI. */
  @Prop({ default: '' }) who: string;
  @Prop({ default: '' }) comment: string;
}

/** Quantité d'un EPI, dans une taille, sur un site. */
@Schema({ collection: 'ppe_stock', timestamps: true })
export class PpeStock {
  @Prop({ type: Types.ObjectId, required: true }) siteId: Types.ObjectId;
  @Prop({ type: String, enum: PPE_KEYS, required: true }) item: PpeKey;
  @Prop({ default: '' }) size: string;
  @Prop({ default: 0, min: 0 }) quantity: number;
  /** Seuil d'alerte : en dessous ou à égalité, il faut commander. */
  @Prop({ default: 0, min: 0 }) min: number;
  @Prop({ type: [SchemaFactory.createForClass(PpeMove)], default: [] }) moves: PpeMove[];
}
export type PpeStockDocument = HydratedDocument<PpeStock>;
export const PpeStockSchema = SchemaFactory.createForClass(PpeStock);
PpeStockSchema.index({ siteId: 1, item: 1, size: 1 }, { unique: true });

@Schema({ _id: false })
export class PpeCheck {
  @Prop({ required: true }) at: Date;
  @Prop({ type: Types.ObjectId, required: true }) by: Types.ObjectId;
  @Prop({ required: true }) ok: boolean;
  @Prop({ default: '' }) comment: string;
}

/** Équipement suivi à la pièce : harnais, détecteur de gaz, appareil respiratoire. */
@Schema({ collection: 'ppe_units', timestamps: true })
export class PpeUnit {
  @Prop({ type: Types.ObjectId, required: true, index: true }) siteId: Types.ObjectId;
  @Prop({ type: String, enum: PPE_KEYS, required: true }) item: PpeKey;
  @Prop({ required: true, trim: true }) serial: string;
  /** Hors service : ne peut plus être remis à personne. */
  @Prop({ default: false }) out: boolean;
  /** Après cette date, l'équipement ne peut plus être remis avant un nouveau contrôle. */
  @Prop({ type: Date, default: null, index: true }) nextCheckAt: Date | null;
  @Prop({ type: [SchemaFactory.createForClass(PpeCheck)], default: [] }) checks: PpeCheck[];
  /** Remise en cours, si quelqu'un l'a. */
  @Prop({ type: Types.ObjectId, default: null }) issueId: Types.ObjectId | null;
  /** 1 : rappel avant le contrôle envoyé ; 2 : retard signalé. */
  @Prop({ default: 0 }) reminded: number;
}
export type PpeUnitDocument = HydratedDocument<PpeUnit>;
export const PpeUnitSchema = SchemaFactory.createForClass(PpeUnit);
PpeUnitSchema.index({ item: 1, serial: 1 }, { unique: true });

export enum IssueStatus {
  Requested = 'requested',
  Refused = 'refused',
  Cancelled = 'cancelled',
  /** Remis, la personne doit confirmer la réception. */
  Given = 'given',
  Held = 'held',
  Returned = 'returned',
  Worn = 'worn',
  Lost = 'lost',
}
export const REASONS = ['new', 'worn', 'lost', 'size'] as const;
export type IssueReason = (typeof REASONS)[number];

/** Un EPI et une personne : demandé, remis, confirmé, puis rendu, usé ou perdu. */
@Schema({ collection: 'ppe_issues', timestamps: true })
export class PpeIssue {
  @Prop({ type: Types.ObjectId, required: true }) siteId: Types.ObjectId;
  @Prop({ type: String, enum: PPE_KEYS, required: true }) item: PpeKey;
  @Prop({ default: '' }) size: string;
  @Prop({ default: 1, min: 1 }) quantity: number;
  @Prop({ type: String, enum: IssueStatus, required: true }) status: IssueStatus;
  @Prop({ type: String, enum: REASONS, default: 'new' }) reason: IssueReason;
  @Prop({ default: '' }) note: string;
  /** Compte de la personne ; null pour un sous-traitant sans compte, connu par son nom. */
  @Prop({ type: Types.ObjectId, default: null, index: true }) holderId: Types.ObjectId | null;
  @Prop({ required: true }) holderName: string;
  @Prop({ type: Types.ObjectId, default: null }) unitId: Types.ObjectId | null;
  @Prop({ default: '' }) serial: string;
  @Prop({ type: Date, default: null }) requestedAt: Date | null;
  @Prop({ type: Date, default: null }) givenAt: Date | null;
  @Prop({ type: Types.ObjectId, default: null }) givenBy: Types.ObjectId | null;
  @Prop({ type: Date, default: null }) receivedAt: Date | null;
  @Prop({ type: Date, default: null }) replaceAt: Date | null;
  @Prop({ type: Date, default: null }) endedAt: Date | null;
  @Prop({ default: '' }) endComment: string;
  /** Ancien EPI que cette demande remplace. */
  @Prop({ type: Types.ObjectId, default: null }) replacesId: Types.ObjectId | null;
  @Prop({ type: Date, default: null }) remindedAt: Date | null;
  @Prop({ type: String, default: null }) clientUuid: string | null;
}
export type PpeIssueDocument = HydratedDocument<PpeIssue>;
export const PpeIssueSchema = SchemaFactory.createForClass(PpeIssue);
PpeIssueSchema.index({ siteId: 1, status: 1 });
PpeIssueSchema.index({ clientUuid: 1 }, { unique: true, partialFilterExpression: { clientUuid: { $type: 'string' } } });
