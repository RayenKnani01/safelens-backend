import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/** Alerte déjà envoyée : la clé unique empêche de prévenir deux fois, même après un redémarrage. */
@Schema({ timestamps: true, collection: 'weathernotices' })
export class WeatherNotice {
  /** `site:jour:danger:niveau`, ou `permit:id:danger:niveau`. */
  @Prop({ required: true, unique: true }) key: string;
  @Prop({ type: Types.ObjectId, required: true, index: true }) siteId: Types.ObjectId;
  @Prop({ type: Types.ObjectId, default: null }) permitId: Types.ObjectId | null;
  @Prop({ required: true }) day: string;
  @Prop({ required: true }) hazard: string;
  @Prop({ required: true }) level: number;
  @Prop({ type: Date, required: true }) from: Date;
  @Prop({ type: Date, required: true }) to: Date;
  @Prop({ required: true }) title: string;
  @Prop({ default: '' }) body: string;
  /** Personnes prévenues. */
  @Prop({ default: 0 }) people: number;
  /** Essai avec la météo d'un jour passé. */
  @Prop({ default: false }) test: boolean;
}
export type WeatherNoticeDocument = HydratedDocument<WeatherNotice>;
export const WeatherNoticeSchema = SchemaFactory.createForClass(WeatherNotice);
WeatherNoticeSchema.index({ createdAt: -1 });

export interface PastDay { d: string; t: number | null; g: number | null }

/** Température maximale et plus forte rafale de chaque jour passé, par site : pour comparer les signalements à la chaleur. */
@Schema({ timestamps: true, collection: 'weatherhistories' })
export class WeatherHistory {
  @Prop({ type: Types.ObjectId, required: true, unique: true }) siteId: Types.ObjectId;
  @Prop({ type: [Object], default: [] }) days: PastDay[];
}
export const WeatherHistorySchema = SchemaFactory.createForClass(WeatherHistory);
