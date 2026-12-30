import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum SiteKind {
  Field = 'field', // champ terrestre
  Offshore = 'offshore', // champ en mer
  Terminal = 'terminal', // terminal pétrolier
  Plant = 'plant', // usine de traitement de gaz
  Refinery = 'refinery',
  Office = 'office',
}

/** Partie d'un site : sert à dire exactement où, dans un signalement ou un permis. */
export enum ZoneKind {
  Well = 'well', // puits, tête de puits
  Process = 'process', // séparation, traitement
  Tank = 'tank', // réservoirs, stockage
  Loading = 'loading', // chargement, jetée
  Pipeline = 'pipeline',
  Power = 'power', // poste électrique, groupes électrogènes
  Workshop = 'workshop', // atelier, magasin
  Living = 'living', // base vie, bureaux
  Other = 'other',
}

@Schema()
export class SiteZone {
  _id: Types.ObjectId;

  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ type: String, enum: ZoneKind, default: ZoneKind.Other })
  kind: ZoneKind;

  /** Place sur le plan, de 0 à 1 depuis le coin en haut à gauche. */
  @Prop({ type: Number, default: null })
  x: number | null;

  @Prop({ type: Number, default: null })
  y: number | null;

  /** Retirée du choix, mais gardée : des signalements ou des permis la citent. */
  @Prop({ default: false })
  removed: boolean;
}
export const SiteZoneSchema = SchemaFactory.createForClass(SiteZone);

/** Repères de sécurité posés sur le plan. */
export enum MarkerKind {
  Assembly = 'assembly', // point de rassemblement
  Exit = 'exit', // issue de secours
  Extinguisher = 'extinguisher',
  FirstAid = 'first_aid',
  Shower = 'shower', // douche de sécurité, lave-œil
  Stop = 'stop', // arrêt d'urgence
}

@Schema({ _id: false })
export class PlanMarker {
  @Prop({ type: String, enum: MarkerKind, required: true })
  kind: MarkerKind;

  @Prop({ default: '', trim: true })
  label: string;

  @Prop({ required: true })
  x: number;

  @Prop({ required: true })
  y: number;
}
export const PlanMarkerSchema = SchemaFactory.createForClass(PlanMarker);

@Schema({ _id: false })
export class SitePlan {
  @Prop({ required: true }) objectKey: string;
  @Prop({ required: true }) width: number;
  @Prop({ required: true }) height: number;
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ type: Types.ObjectId, required: true }) by: Types.ObjectId;
}
export const SitePlanSchema = SchemaFactory.createForClass(SitePlan);

@Schema({ timestamps: true })
export class Site {
  @Prop({ required: true, unique: true, trim: true })
  name: string;

  /** Code court, ex. MSK, HSD. */
  @Prop({ trim: true, uppercase: true })
  code?: string;

  /** Région / gouvernorat (texte libre). */
  @Prop()
  location?: string;

  @Prop({ type: String, enum: SiteKind, default: SiteKind.Field })
  kind: SiteKind;

  @Prop()
  operator?: string;

  @Prop({ type: Number, default: null })
  lat: number | null;

  @Prop({ type: Number, default: null })
  lng: number | null;

  /** true = position indicative (centre approximatif du site). */
  @Prop({ default: true })
  approximate: boolean;

  /** D'où vient la position (traçabilité). */
  @Prop()
  source?: string;

  /** Où se retrouver quand il faut évacuer. */
  @Prop({ default: '' })
  assemblyPoint: string;

  /** Numéro interne à appeler (poste de garde, salle de contrôle). */
  @Prop({ default: '' })
  emergencyPhone: string;

  /** false : site fermé. Il disparaît des choix, son historique reste. */
  @Prop({ default: true })
  active: boolean;

  @Prop({ type: Date, default: null })
  closedAt: Date | null;

  @Prop({ default: '' })
  closedReason: string;

  /** Code de la liste fournie avec l'application : le site renommé n'est pas ajouté une deuxième fois au démarrage. */
  @Prop({ type: String, default: null })
  seedKey: string | null;

  @Prop({ type: [SiteZoneSchema], default: [] })
  zones: SiteZone[];

  @Prop({ type: SitePlanSchema, default: null })
  plan: SitePlan | null;

  @Prop({ type: [PlanMarkerSchema], default: [] })
  markers: PlanMarker[];
}

export type SiteDocument = HydratedDocument<Site>;
export const SiteSchema = SchemaFactory.createForClass(Site);
