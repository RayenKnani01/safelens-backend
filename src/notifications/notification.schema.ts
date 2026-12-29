import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum NotificationKind {
  IncidentSubmitted = 'incident_submitted',
  IncidentCritical = 'incident_critical',
  IncidentReturned = 'incident_returned',
  IncidentApproved = 'incident_approved',
  IncidentToVerify = 'incident_to_verify',
  IncidentClosed = 'incident_closed',
  ActionAssigned = 'action_assigned',
  ActionDone = 'action_done',
  ActionVerified = 'action_verified',
  ActionRejected = 'action_rejected',
  ActionOverdue = 'action_overdue',
  ActionEscalated = 'action_escalated',
  InspectionAssigned = 'inspection_assigned',
  InspectionDone = 'inspection_done',
  InspectionReminder = 'inspection_reminder',
  InspectionOverdue = 'inspection_overdue',
  HandoverPosted = 'handover_posted',
  MonthlyReport = 'monthly_report',
  AccountRequested = 'account_requested',
  PermitToApprove = 'permit_to_approve',
  PermitApproved = 'permit_approved',
  PermitRejected = 'permit_rejected',
  PermitSuspended = 'permit_suspended',
  PermitExpiring = 'permit_expiring',
  PermitExpired = 'permit_expired',
  PermitToClose = 'permit_to_close',
  PermitClosed = 'permit_closed',
  PpeRequested = 'ppe_requested',
  PpeGiven = 'ppe_given',
  PpeRefused = 'ppe_refused',
  PpeLowStock = 'ppe_low_stock',
  PpeRenewal = 'ppe_renewal',
  PpeCheckDue = 'ppe_check_due',
  PpeUnsafe = 'ppe_unsafe',
  EmergencyStarted = 'emergency_started',
  EmergencyHelp = 'emergency_help',
  EmergencyReminder = 'emergency_reminder',
  EmergencyDrill = 'emergency_drill',
  EmergencyEnded = 'emergency_ended',
  WeatherAlert = 'weather_alert',
  WeatherPermit = 'weather_permit',
  WeatherTest = 'weather_test',
}

/** Notification dans l'application (cloche web, écran mobile). */
@Schema({ timestamps: true })
export class Notification {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, enum: NotificationKind, required: true })
  kind: NotificationKind;

  @Prop({ required: true })
  title: string;

  @Prop({ default: '' })
  body: string;

  @Prop({ type: Types.ObjectId, default: null })
  incidentId: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, default: null })
  actionId: Types.ObjectId | null;

  /** Autre objet concerné (inspection, passation…). */
  @Prop({ type: Types.ObjectId, default: null })
  targetId: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  readAt: Date | null;
}

export type NotificationDocument = HydratedDocument<Notification>;
export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.index({ userId: 1, createdAt: -1 });
