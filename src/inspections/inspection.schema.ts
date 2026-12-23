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

/** Photo d'un point non conforme, prise par l'inspecteur ; recopiée dans l'incident ouvert. */
@Schema({ _id: true })
export class InspectionPhoto {
  _id: Types.ObjectId;
  @Prop({ required: true }) itemKey: string;
  @Prop({ required: true }) objectKey: string;
  @Prop({ required: true }) mimeType: string;
  @Prop({ required: true }) size: number;
  @Prop({ type: Date, default: () => new Date() }) createdAt: Date;
}
export const InspectionPhotoSchema = SchemaFactory.createForClass(InspectionPhoto);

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
  @Prop({ type: [InspectionPhotoSchema], default: [] }) photos: InspectionPhoto[];
  /** Lancée par l'inspecteur lui-même sur le terrain, sans planification. */
  @Prop({ default: false }) spontaneous: boolean;
  /** Récurrence qui l'a créée, le cas échéant. */
  @Prop({ type: Types.ObjectId, default: null, index: true }) scheduleId: Types.ObjectId | null;
  @Prop({ type: Date, default: null }) reminderSentAt: Date | null;
  @Prop({ type: Date, default: null }) escalatedAt: Date | null;
}

export enum Frequency {
  Weekly = 'weekly',
  Monthly = 'monthly',
}

/** Récurrence : une checklist à refaire chaque semaine ou chaque mois, sur un site, par un inspecteur. */
@Schema({ timestamps: true, collection: 'inspection_schedules' })
export class InspectionSchedule {
  @Prop({ type: Types.ObjectId, required: true }) templateId: Types.ObjectId;
  @Prop({ type: Types.ObjectId, default: null }) siteId: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId, required: true }) assigneeId: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) createdBy: Types.ObjectId;
  @Prop({ type: String, enum: Frequency, required: true }) frequency: Frequency;
  /** Jour de la semaine (1 = lundi … 7 = dimanche) pour une récurrence hebdomadaire. */
  @Prop({ default: 1 }) weekday: number;
  /** Jour du mois (1 à 28) pour une récurrence mensuelle. */
  @Prop({ default: 1 }) dayOfMonth: number;
  @Prop({ type: Date, required: true }) startDate: Date;
  @Prop({ default: true, index: true }) active: boolean;
  /** Dernière échéance déjà créée : les suivantes partent de là. */
  @Prop({ type: Date, default: null }) lastDueDate: Date | null;
}

export type ChecklistDocument = HydratedDocument<ChecklistTemplate>;
export type InspectionDocument = HydratedDocument<Inspection>;
export const ChecklistSchema = SchemaFactory.createForClass(ChecklistTemplate);
export const InspectionSchema = SchemaFactory.createForClass(Inspection);
export type ScheduleDocument = HydratedDocument<InspectionSchedule>;
export const InspectionScheduleSchema = SchemaFactory.createForClass(InspectionSchedule);
