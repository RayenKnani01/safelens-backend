import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ _id: false })
export class ChecklistItem {
  /** Identifiant stable du point dans la checklist. */
  @Prop({ required: true }) key: string;
  @Prop({ required: true }) text: string;
  /** Gravité de l'incident créé si le point n'est pas conforme. */
  @Prop({ default: 'medium' }) severity: string;
}

/** Modèle de checklist (EPI, travaux à chaud, stockage…), modifiable par le superviseur ou le responsable HSE. */
@Schema({ timestamps: true, collection: 'checklists' })
export class ChecklistTemplate {
  @Prop({ required: true, trim: true }) name: string;
  @Prop({ default: '' }) description: string;
  @Prop({ type: [ChecklistItem], default: [] }) items: ChecklistItem[];
  @Prop({ default: true }) active: boolean;
  @Prop({ type: Types.ObjectId, default: null }) createdBy: Types.ObjectId | null;
}

@Schema({ _id: false })
export class InspectionAnswer {
  @Prop({ required: true }) key: string;
  /** ok = conforme, nok = non conforme, na = sans objet */
  @Prop({ required: true, enum: ['ok', 'nok', 'na'] }) value: string;
  @Prop({ default: '' }) comment: string;
}

export enum InspectionStatus {
  Planned = 'planned',
  Done = 'done',
}

/** Inspection planifiée : une checklist à dérouler sur un site, par un inspecteur, avant une date. */
@Schema({ timestamps: true, collection: 'inspections' })
export class Inspection {
  @Prop({ type: Types.ObjectId, required: true }) templateId: Types.ObjectId;
  @Prop({ required: true }) title: string;
  /** Copie des points au moment de la planification (le modèle peut changer ensuite). */
  @Prop({ type: [ChecklistItem], default: [] }) items: ChecklistItem[];
  @Prop({ type: Types.ObjectId, default: null }) siteId: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId, required: true, index: true }) assigneeId: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) createdBy: Types.ObjectId;
  @Prop({ type: Date, required: true }) dueDate: Date;
  @Prop({ type: String, enum: InspectionStatus, default: InspectionStatus.Planned, index: true }) status: InspectionStatus;
  @Prop({ type: [InspectionAnswer], default: [] }) answers: InspectionAnswer[];
  @Prop({ default: '' }) note: string;
  @Prop({ type: Date, default: null }) completedAt: Date | null;
  /** Incidents ouverts automatiquement pour les points non conformes. */
  @Prop({ type: [Types.ObjectId], default: [] }) incidentIds: Types.ObjectId[];
}

export type ChecklistDocument = HydratedDocument<ChecklistTemplate>;
export type InspectionDocument = HydratedDocument<Inspection>;
export const ChecklistSchema = SchemaFactory.createForClass(ChecklistTemplate);
export const InspectionSchema = SchemaFactory.createForClass(Inspection);
