import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum HandoverStatus {
  Processing = 'processing',
  Ready = 'ready',
  Failed = 'failed',
}

@Schema({ _id: false })
export class HandoverAck {
  @Prop({ type: Types.ObjectId, required: true }) userId: Types.ObjectId;
  @Prop({ type: Date, required: true }) at: Date;
}

/** Passation de poste dictée : note vocale transcrite et résumée par l'IA pour l'équipe suivante. */
@Schema({ timestamps: true, collection: 'handovers' })
export class Handover {
  @Prop({ type: Types.ObjectId, default: null, index: true }) siteId: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId, required: true }) authorId: Types.ObjectId;
  @Prop({ required: true }) objectKey: string;
  @Prop({ required: true }) mimeType: string;
  @Prop({ default: 0 }) size: number;
  @Prop({ default: null, type: String }) language: string | null;
  @Prop({ type: String, enum: HandoverStatus, default: HandoverStatus.Processing }) status: HandoverStatus;
  @Prop({ default: '' }) transcript: string;
  @Prop({ default: '' }) summary: string;
  @Prop({ type: [String], default: [] }) inProgress: string[];
  @Prop({ type: [String], default: [] }) risks: string[];
  @Prop({ type: [String], default: [] }) toDo: string[];
  @Prop({ default: '' }) error: string;
  @Prop({ type: [HandoverAck], default: [] }) acknowledgedBy: HandoverAck[];
}

export type HandoverDocument = HydratedDocument<Handover>;
export const HandoverSchema = SchemaFactory.createForClass(Handover);
HandoverSchema.index({ createdAt: -1 });
