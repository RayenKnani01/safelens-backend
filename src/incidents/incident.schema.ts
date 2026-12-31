import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { EmergencyKind } from '../emergencies/emergency.schema';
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

  /** Langue parlée choisie par l'inspecteur pour une note vocale (fr, ar, en) ; null = détection automatique. */
  @Prop({ type: String, default: null })
  spokenLanguage: string | null;
}
export const MediaItemSchema = SchemaFactory.createForClass(MediaItem);

@Schema({ _id: false })
export class AiDetection {
  @Prop({ type: Types.ObjectId, required: true })
  mediaId: Types.ObjectId;

  @Prop({ required: true })
  label: string;

  @Prop({ required: true })
  confidence: number;

  /** [x1, y1, x2, y2] normalisés 0–1. */
  @Prop({ type: [Number], default: [] })
  box: number[];
}

/** Brouillon proposé par l'IA. Rien n'est copié dans l'incident sans validation humaine (accept). */
@Schema({ _id: false })
export class AiDraft {
  @Prop({ type: String, enum: ['none', 'pending', 'done', 'failed', 'unavailable'], default: 'none' })
  status: 'none' | 'pending' | 'done' | 'failed' | 'unavailable';

  @Prop({ type: String, default: null })
  error: string | null;

  @Prop({ type: [AiDetection], default: [] })
  detections: AiDetection[];

  /** La détection d'images a-t-elle pu tourner (modèle entraîné) ? */
  @Prop({ default: false })
  detectionRan: boolean;

  @Prop({ type: Object, default: null })
  proposal: Record<string, any> | null;

  @Prop({ type: String, default: null })
  suggestedSeverity: string | null;

  @Prop({ type: Number, default: null })
  riskScore: number | null;

  @Prop({ type: String, default: null })
  riskReason: string | null;

  @Prop({ type: String, default: null })
  model: string | null;

  @Prop({ type: Date, default: null })
  generatedAt: Date | null;

  @Prop({ type: Date, default: null })
  acceptedAt: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  acceptedBy: Types.ObjectId | null;

  @Prop({ type: [Types.ObjectId], default: [] })
  analyzedMedia: Types.ObjectId[];

  /** Champs que la note et les photos ne permettent pas de remplir : à compléter par l'inspecteur. */
  @Prop({ type: [String], default: [] })
  missingFields: string[];

  /** Site reconnu dans la note ou le lieu (« El Borma », « Miskar »…). */
  @Prop({ type: Types.ObjectId, ref: 'Site', default: null })
  suggestedSiteId: Types.ObjectId | null;

  /** Zone de ce site citée dans la note (« puits EB-12 »). */
  @Prop({ type: Types.ObjectId, default: null })
  suggestedZoneId: Types.ObjectId | null;

  /** Champs gardés tels que proposés par l'IA (traçabilité). */
  @Prop({ type: [String], default: [] })
  acceptedFields: string[];
}

@Schema({ _id: false })
export class PlanSpot {
  @Prop({ required: true }) x: number;
  @Prop({ required: true }) y: number;
}

/** Évacuation décidée par l'analyse du rapport. */
@Schema({ _id: false })
export class AutoEvacuation {
  /** needs_site : on ne sait pas quel site vider ; skipped : rapport ancien, ou site déjà en évacuation. */
  @Prop({ type: String, enum: ['needs_site', 'counting', 'started', 'cancelled', 'skipped'], required: true })
  status: 'needs_site' | 'counting' | 'started' | 'cancelled' | 'skipped';
  @Prop({ type: String, enum: EmergencyKind, required: true }) kind: EmergencyKind;
  /** Moment du départ. */
  @Prop({ type: Date, default: null }) at: Date | null;
  @Prop({ type: Types.ObjectId, default: null }) siteId: Types.ObjectId | null;
  /** Issues trop proches du danger. */
  @Prop({ type: [SchemaFactory.createForClass(PlanSpot)], default: [] }) avoid: PlanSpot[];
  @Prop({ type: Types.ObjectId, default: null }) emergencyId: Types.ObjectId | null;
  /** Qui l'a annulée. */
  @Prop({ type: Types.ObjectId, default: null }) by: Types.ObjectId | null;
}

/** Météo au moment et à l'endroit du signalement (Open-Meteo), avec les niveaux de DerrickSafe de 0 à 3. */
@Schema({ _id: false })
export class IncidentWeather {
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ required: true }) temp: number;
  @Prop({ required: true }) humidity: number;
  @Prop({ required: true }) wind: number;
  @Prop({ required: true }) gust: number;
  @Prop({ type: Number, default: null }) dust: number | null;
  @Prop({ required: true }) heat: number;
  @Prop({ required: true }) windLevel: number;
  @Prop({ required: true }) sand: number;
  /** Minutes de travail modéré conseillées par heure. */
  @Prop({ required: true }) work: number;
}

@Schema({ timestamps: true })
export class Incident {
  /** Référence lisible, ex. INC-2026-0042. */
  @Prop({ required: true, unique: true })
  reference: string;

  /** Vide possible tant que le rapport est un brouillon ; exigé (≥ 3 caractères) à l'envoi. */
  @Prop({ default: '', trim: true })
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

  /** Zone du site ; le lieu en clair précise l'équipement. */
  @Prop({ type: Types.ObjectId, default: null })
  zoneId: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  reporterId: Types.ObjectId;

  /** Moment de l'incident (peut précéder la création si saisi hors ligne). */
  @Prop({ required: true })
  occurredAt: Date;

  /** Identifiant généré par le mobile : évite les doublons à la synchronisation hors ligne. */
  @Prop({ type: String, default: null })
  clientUuid: string | null;

  /** Recherche sémantique (assistant) : vecteur du texte de l'incident, recalculé quand il change. */
  @Prop({ type: [Number], default: undefined, select: false })
  embedding?: number[];

  @Prop({ type: Boolean, default: true, index: true })
  embeddingStale: boolean;

  @Prop({ type: IncidentWeather, default: null })
  weather: IncidentWeather | null;

  /** Demandes de météo sans résultat ; on arrête après quelques essais. */
  @Prop({ default: 0 })
  weatherTries: number;

  @Prop({ type: [HistoryEntry], default: [] })
  history: HistoryEntry[];

  /** Photos et notes vocales (fichiers dans le stockage, métadonnées ici). */
  @Prop({ type: [MediaItemSchema], default: [] })
  media: MediaItem[];

  @Prop({ type: AiDraft, default: () => ({ status: 'none' }) })
  aiDraft: AiDraft;

  @Prop({ type: SchemaFactory.createForClass(AutoEvacuation), default: null })
  evacuation: AutoEvacuation | null;
}

export type IncidentDocument = HydratedDocument<Incident>;
export const IncidentSchema = SchemaFactory.createForClass(Incident);
IncidentSchema.index({ location: '2dsphere' }, { sparse: true });
IncidentSchema.index({ reporterId: 1, clientUuid: 1 }, { unique: true, partialFilterExpression: { clientUuid: { $type: 'string' } } });
IncidentSchema.index({ title: 'text', description: 'text', reference: 'text' });
