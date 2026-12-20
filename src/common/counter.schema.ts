import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Compteurs séquentiels (ex. références INC-2026-0001). */
@Schema({ versionKey: false })
export class Counter {
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ default: 0 })
  seq: number;
}

export const CounterSchema = SchemaFactory.createForClass(Counter);
