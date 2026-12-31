import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum EmergencyKind {
  Unknown = 'unknown',
  Fire = 'fire',
  Gas = 'gas',
  Injury = 'injury',
  Other = 'other',
}

export enum PersonStatus {
  /** N'a pas répondu : à chercher. */
  Waiting = 'waiting',
  Safe = 'safe',
  Help = 'help',
  /** N'était pas sur le site. */
  Away = 'away',
}

@Schema({ _id: false })
export class Position {
  @Prop({ required: true }) lat: number;
  @Prop({ required: true }) lng: number;
  /** Rayon d'erreur du GPS, en mètres. */
  @Prop({ type: Number, default: null }) accuracy: number | null;
  @Prop({ type: Date, required: true }) at: Date;
}
export const PositionSchema = SchemaFactory.createForClass(Position);

@Schema({ _id: false })
export class EmergencyPerson {
  @Prop({ type: Types.ObjectId, required: true }) userId: Types.ObjectId;
  @Prop({ type: String, enum: PersonStatus, default: PersonStatus.Waiting }) status: PersonStatus;
  @Prop({ type: Date, default: null }) at: Date | null;
  /** Qui a répondu : la personne, ou un responsable qui l'a vue. */
  @Prop({ type: Types.ObjectId, default: null }) by: Types.ObjectId | null;
  @Prop({ default: '' }) note: string;
  @Prop({ type: PositionSchema, default: null }) position: Position | null;
}
export const EmergencyPersonSchema = SchemaFactory.createForClass(EmergencyPerson);

/** Issue de secours du plan, recopiée ici : le plan peut changer après l'alerte. */
@Schema({ _id: false })
export class AvoidedExit {
  @Prop({ default: '' }) label: string;
  @Prop({ required: true }) x: number;
  @Prop({ required: true }) y: number;
}
export const AvoidedExitSchema = SchemaFactory.createForClass(AvoidedExit);

@Schema({ _id: false })
export class EmergencyEvent {
  @Prop({ required: true }) event: string;
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ type: Types.ObjectId, default: null }) by: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId, default: null }) target: Types.ObjectId | null;
  @Prop({ default: '' }) comment: string;
}
export const EmergencyEventSchema = SchemaFactory.createForClass(EmergencyEvent);

/** Alerte sur un site, et appel de toutes les personnes qui y travaillent. */
@Schema({ timestamps: true, collection: 'emergencies', optimisticConcurrency: true })
export class Emergency {
  @Prop({ required: true, unique: true }) reference: string;
  @Prop({ type: Types.ObjectId, required: true, index: true }) siteId: Types.ObjectId;
  /** Exercice : même déroulement, annoncé comme tel partout. */
  @Prop({ default: false }) drill: boolean;
  @Prop({ type: String, enum: EmergencyKind, default: EmergencyKind.Unknown }) kind: EmergencyKind;
  @Prop({ default: '' }) message: string;
  /** Tout le monde doit sortir : évacuation, exercice, ou SOS suivi d'une évacuation. */
  @Prop({ default: false }) evacuate: boolean;
  /** Lancée par l'analyse d'un rapport, sans décision d'un responsable. */
  @Prop({ default: false }) auto: boolean;
  /** Issues à ne pas prendre. Les autres issues du plan sont proposées à tout le monde. */
  @Prop({ type: [AvoidedExitSchema], default: [] }) avoid: AvoidedExit[];
  @Prop({ default: true, index: true }) active: boolean;

  @Prop({ type: Types.ObjectId, required: true }) startedBy: Types.ObjectId;
  @Prop({ type: Date, required: true, index: true }) startedAt: Date;
  /** Endroit de l'appel à l'aide. */
  @Prop({ type: PositionSchema, default: null }) position: Position | null;

  @Prop({ type: [EmergencyPersonSchema], default: [] }) people: EmergencyPerson[];
  @Prop({ type: [EmergencyEventSchema], default: [] }) events: EmergencyEvent[];

  @Prop({ default: 0 }) reminders: number;
  @Prop({ type: Date, default: null }) remindedAt: Date | null;

  @Prop({ type: Date, default: null }) closedAt: Date | null;
  @Prop({ type: Types.ObjectId, default: null }) closedBy: Types.ObjectId | null;
  @Prop({ type: String, enum: ['', 'resolved', 'false_alarm', 'interrupted'], default: '' }) outcome: string;
  @Prop({ default: '' }) comment: string;
  /** Identifiant donné par le téléphone : un SOS répété faute de réseau n'en crée pas deux. */
  @Prop({ type: String, default: null }) clientUuid: string | null;
}

export type EmergencyDocument = HydratedDocument<Emergency>;
export const EmergencySchema = SchemaFactory.createForClass(Emergency);
// Une seule alerte à la fois par site, même si deux personnes appuient au même instant.
EmergencySchema.index({ siteId: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_per_site' });
EmergencySchema.index({ clientUuid: 1 }, { unique: true, partialFilterExpression: { clientUuid: { $type: 'string' } } });
