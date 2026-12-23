import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Compteur d'essais (connexion, codes) ; MongoDB l'efface seul une fois `resetAt` passé. */
@Schema({ versionKey: false })
export class Throttle {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ default: 0 })
  count: number;

  @Prop({ type: Date, required: true })
  resetAt: Date;
}

export const ThrottleSchema = SchemaFactory.createForClass(Throttle);
ThrottleSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });
