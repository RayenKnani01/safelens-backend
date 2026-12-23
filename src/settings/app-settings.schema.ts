import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Nombre de sites qu'un employé peut couvrir tant que l'administrateur n'a rien choisi. */
export const DEFAULT_MAX_SITES = 4;

/** Réglages de la plateforme : un seul document (`_id: 'app'`). */
@Schema({ versionKey: false, timestamps: true })
export class AppSettings {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ default: DEFAULT_MAX_SITES, min: 1, max: 50 })
  maxSitesPerUser: number;
}

export const AppSettingsSchema = SchemaFactory.createForClass(AppSettings);
