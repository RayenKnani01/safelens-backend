import { ActionStatus } from './actions/action.schema';
import { IncidentStatus, IncidentType, Severity } from './incident.enums';

/** Libellés français, communs au PDF, à l'export Excel et aux indicateurs. */
export const TYPE_LABELS: Record<IncidentType, string> = {
  ppe: 'EPI manquant', fire: 'Incendie', smoke: 'Fumée', leak: 'Fuite', spill: 'Déversement', fall: 'Chute / hauteur',
  electrical: 'Électrique', near_miss: 'Presque-accident', other: 'Autre',
};
export const SEVERITY_LABELS: Record<Severity, string> = { low: 'Faible', medium: 'Moyenne', high: 'Élevée', critical: 'Critique' };
export const STATUS_LABELS: Record<IncidentStatus, string> = {
  draft: 'Brouillon', submitted: 'À valider', returned: 'Renvoyé', approved: 'Validé',
  actions_in_progress: 'Actions en cours', verification: 'En vérification', closed: 'Clôturé',
};
export const ACTION_STATUS_LABELS: Record<ActionStatus, string> = { open: 'À faire', done: 'Réalisée', verified: 'Vérifiée' };
export const DETECTION_LABELS: Record<string, string> = {
  person: 'personne', helmet: 'casque', no_helmet: 'sans casque', vest: 'gilet', no_vest: 'sans gilet', fire: 'feu', smoke: 'fumée',
};
