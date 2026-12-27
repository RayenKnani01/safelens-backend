import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export enum SiteKind {
  Field = 'field', // champ terrestre
  Offshore = 'offshore', // champ en mer
  Terminal = 'terminal', // terminal pétrolier
  Plant = 'plant', // usine de traitement de gaz
  Refinery = 'refinery',
  Office = 'office',
}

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

  @Prop({ default: true })
  active: boolean;
}

export type SiteDocument = HydratedDocument<Site>;
export const SiteSchema = SchemaFactory.createForClass(Site);
