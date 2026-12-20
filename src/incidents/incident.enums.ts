import { Role } from '../common/role.enum';

export enum IncidentType {
  Ppe = 'ppe',               // EPI manquant
  Fire = 'fire',
  Smoke = 'smoke',
  Leak = 'leak',             // fuite (gaz, huile)
  Spill = 'spill',           // déversement
  Fall = 'fall',             // chute / travail en hauteur
  Electrical = 'electrical',
  NearMiss = 'near_miss',    // presque-accident
  Other = 'other',
}

export enum Severity {
  Low = 'low',
  Medium = 'medium',
  High = 'high',
  Critical = 'critical',
}

export enum IncidentStatus {
  Draft = 'draft',
  Submitted = 'submitted',
  Returned = 'returned',
  Approved = 'approved',
  ActionsInProgress = 'actions_in_progress',
  Verification = 'verification',
  Closed = 'closed',
}

/** Rôles qui créent des incidents (terrain). */
export const REPORTER_ROLES = [Role.Inspector, Role.Supervisor, Role.HseManager];

/** Rôles qui voient tous les incidents (les inspecteurs ne voient que les leurs). */
export const SEE_ALL_ROLES = [Role.Supervisor, Role.HseManager, Role.Admin, Role.Viewer];

type Who = 'reporter' | Role;

export interface TransitionRule {
  from: IncidentStatus;
  to: IncidentStatus;
  by: Who[];
  commentRequired?: boolean;
}

/** Workflow : draft → submitted → (returned) → approved → actions_in_progress → verification → closed. */
export const TRANSITIONS: TransitionRule[] = [
  { from: IncidentStatus.Draft, to: IncidentStatus.Submitted, by: ['reporter'] },
  { from: IncidentStatus.Submitted, to: IncidentStatus.Approved, by: [Role.Supervisor, Role.HseManager] },
  { from: IncidentStatus.Submitted, to: IncidentStatus.Returned, by: [Role.Supervisor, Role.HseManager], commentRequired: true },
  { from: IncidentStatus.Returned, to: IncidentStatus.Submitted, by: ['reporter'] },
  { from: IncidentStatus.Approved, to: IncidentStatus.ActionsInProgress, by: [Role.Supervisor, Role.HseManager] },
  { from: IncidentStatus.ActionsInProgress, to: IncidentStatus.Verification, by: [Role.Supervisor, Role.HseManager] },
  { from: IncidentStatus.Verification, to: IncidentStatus.Closed, by: [Role.HseManager] },
  { from: IncidentStatus.Verification, to: IncidentStatus.ActionsInProgress, by: [Role.HseManager], commentRequired: true },
];

/** Statuts où le déclarant peut encore modifier son rapport. */
export const EDITABLE_STATUSES = [IncidentStatus.Draft, IncidentStatus.Returned];
