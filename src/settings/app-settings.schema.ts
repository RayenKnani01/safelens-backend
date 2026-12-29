import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DEFAULT_WIND_LIMIT } from '../weather/weather.rules';

/** Nombre de sites qu'un employé peut couvrir tant que l'administrateur n'a rien choisi. */
export const DEFAULT_MAX_SITES = 4;

/** Réglages de la plateforme : un seul document (`_id: 'app'`). */
@Schema({ versionKey: false, timestamps: true })
export class AppSettings {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ default: DEFAULT_MAX_SITES, min: 1, max: 50 })
  maxSitesPerUser: number;

  /** Les personnes peuvent demander un compte (un administrateur valide toujours). */
  @Prop({ default: true })
  signupEnabled: boolean;

  /** Domaines d'e-mail acceptés à l'inscription ; vide = tous. */
  @Prop({ type: [String], default: [] })
  allowedEmailDomains: string[];

  /** Rafales (km/h) au-delà desquelles DerrickSafe déconseille le levage et le travail en hauteur. */
  @Prop({ default: DEFAULT_WIND_LIMIT, min: 20, max: 72 })
  windLimit: number;
}

export const AppSettingsSchema = SchemaFactory.createForClass(AppSettings);
