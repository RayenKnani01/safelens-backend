import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum ActionStatus {
  Open = 'open',           // assignée, à faire
  Done = 'done',           // réalisée par le responsable, preuve jointe : à vérifier
  Verified = 'verified',   // vérifiée par le superviseur / responsable HSE
}

@Schema({ _id: false })
export class ActionProof {
  @Prop({ required: true }) objectKey: string;
  @Prop({ required: true }) mimeType: string;
  @Prop({ required: true }) size: number;
}

@Schema({ _id: false })
export class ActionEvent {
  @Prop({ required: true }) at: Date;
  @Prop({ type: Types.ObjectId, required: true }) by: Types.ObjectId;
  /** created, done, verified, rejected, reassigned */
  @Prop({ required: true }) event: string;
  @Prop() comment?: string;
}

/** Action corrective liée à un incident : responsable, échéance, preuve de réalisation. */
@Schema({ timestamps: true, collection: 'actions' })
export class CorrectiveAction {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  incidentId: Types.ObjectId;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ default: '' })
  description: string;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  assigneeId: Types.ObjectId;

  @Prop({ type: Date, required: true })
  dueDate: Date;

  @Prop({ type: String, enum: ActionStatus, default: ActionStatus.Open, index: true })
  status: ActionStatus;

  /** Proposée par l'IA dans le rapport (traçabilité). */
  @Prop({ default: false })
  fromAi: boolean;

  @Prop({ type: Types.ObjectId, required: true })
  createdBy: Types.ObjectId;

  @Prop({ default: '' })
  completionNote: string;

  @Prop({ type: ActionProof, default: null })
  proof: ActionProof | null;

  @Prop({ type: Date, default: null })
  completedAt: Date | null;

  @Prop({ type: Date, default: null })
  verifiedAt: Date | null;

  /** Rappel de retard déjà envoyé. */
  @Prop({ type: Date, default: null })
  overdueNotifiedAt: Date | null;

  /** Escalade au responsable HSE déjà faite (retard prolongé). */
  @Prop({ type: Date, default: null })
  escalatedAt: Date | null;

  @Prop({ type: [ActionEvent], default: [] })
  history: ActionEvent[];
}

export type ActionDocument = HydratedDocument<CorrectiveAction>;
export const ActionSchema = SchemaFactory.createForClass(CorrectiveAction);
