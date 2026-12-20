import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { IncidentStatus, IncidentType, Severity } from './incident.enums';
import { MediaKind, TranscriptStatus } from './media/media.types';

@Schema({ _id: false })
export class GeoPoint {
  @Prop({ type: String, enum: ['Point'], default: 'Point' })
  type: 'Point';

  /** [longitude, latitude] (ordre GeoJSON). */
  @Prop({ type: [Number], required: true })
  coordinates: number[];
}

@Schema({ _id: false })
export class HistoryEntry {
  @Prop({ required: true })
  at: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  by: Types.ObjectId;

  @Prop({ type: String, enum: IncidentStatus, default: null })
  from: IncidentStatus | null;

  @Prop({ type: String, enum: IncidentStatus, required: true })
  to: IncidentStatus;

  @Prop()
  comment?: string;
}

@Schema({ _id: false })
export class Transcript {
  @Prop({ type: String, enum: TranscriptStatus, default: TranscriptStatus.None })
  status: TranscriptStatus;

  @Prop({ default: '' })
  text: string;

  @Prop({ type: String, default: null })
  language: string | null;

  @Prop({ type: String, default: null })
  error: string | null;
}

@Schema()
export class MediaItem {
  _id: Types.ObjectId;

  @Prop({ type: String, enum: MediaKind, required: true })
  kind: MediaKind;

  /** Clé dans le stockage (disque ou MinIO). */
  @Prop({ required: true })
  objectKey: string;

  @Prop({ required: true })
  mimeType: string;

  @Prop({ required: true })
  size: number;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  uploadedBy: Types.ObjectId;

  @Prop({ required: true })
  createdAt: Date;

  @Prop({ type: Transcript, default: () => ({ status: TranscriptStatus.None }) })
  transcript: Transcript;
}
export const MediaItemSchema = SchemaFactory.createForClass(MediaItem);

@Schema({ timestamps: true })
export class Incident {
  /** Référence lisible, ex. INC-2026-0042. */
  @Prop({ required: true, unique: true })
  reference: string;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ default: '' })
  description: string;

  @Prop({ type: String, enum: IncidentType, default: IncidentType.Other })
  type: IncidentType;

  @Prop({ type: String, enum: Severity, default: Severity.Medium, index: true })
  severity: Severity;

  @Prop({ type: String, enum: IncidentStatus, default: IncidentStatus.Draft, index: true })
  status: IncidentStatus;

  @Prop({ type: GeoPoint, default: null })
  location: GeoPoint | null;

  /** Lieu en clair : zone, unité, équipement. */
  @Prop({ default: '' })
  place: string;

  @Prop({ type: Types.ObjectId, ref: 'Site', default: null, index: true })
  siteId: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  reporterId: Types.ObjectId;

  /** Moment de l'incident (peut précéder la création si saisi hors ligne). */
  @Prop({ required: true })
  occurredAt: Date;

  /** Identifiant généré par le mobile : évite les doublons à la synchronisation hors ligne. */
  @Prop({ type: String, default: null })
  clientUuid: string | null;

  @Prop({ type: [HistoryEntry], default: [] })
  history: HistoryEntry[];

  /** Photos et notes vocales (fichiers dans le stockage, métadonnées ici). */
  @Prop({ type: [MediaItemSchema], default: [] })
  media: MediaItem[];
}

export type IncidentDocument = HydratedDocument<Incident>;
export const IncidentSchema = SchemaFactory.createForClass(Incident);
IncidentSchema.index({ location: '2dsphere' }, { sparse: true });
IncidentSchema.index({ reporterId: 1, clientUuid: 1 }, { unique: true, partialFilterExpression: { clientUuid: { $type: 'string' } } });
IncidentSchema.index({ title: 'text', description: 'text', reference: 'text' });
