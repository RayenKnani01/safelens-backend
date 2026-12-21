import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Synthèse HSE d'un mois, rédigée par l'IA à partir des indicateurs (gardée pour être relue et partagée). */
@Schema({ timestamps: true, collection: 'monthly_reports' })
export class MonthlyReport {
  /** AAAA-MM */
  @Prop({ required: true, unique: true }) month: string;
  @Prop({ required: true }) title: string;
  @Prop({ default: '' }) overview: string;
  @Prop({ type: [String], default: [] }) highlights: string[];
  @Prop({ type: [String], default: [] }) recommendations: string[];
  @Prop({ type: Object, default: {} }) kpis: Record<string, unknown>;
  @Prop({ type: Types.ObjectId, default: null }) generatedBy: Types.ObjectId | null;
}

export type MonthlyReportDocument = HydratedDocument<MonthlyReport>;
export const MonthlyReportSchema = SchemaFactory.createForClass(MonthlyReport);
