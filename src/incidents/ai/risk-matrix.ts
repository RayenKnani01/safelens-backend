import { Severity } from '../incident.enums';

/**
 * Matrice de risque 5×5 (probabilité × conséquence), usage HSE courant.
 *   1–4 faible · 5–9 moyen · 10–14 élevé · 15–25 critique
 * Planchers liés aux détections : des flammes visibles ne descendent jamais sous « élevé »,
 * de la fumée sous « moyen ».
 */
export function riskScore(probability: number, consequence: number): number {
  const p = Math.min(5, Math.max(1, Math.round(probability)));
  const c = Math.min(5, Math.max(1, Math.round(consequence)));
  return p * c;
}

const ORDER = [Severity.Low, Severity.Medium, Severity.High, Severity.Critical];

export function severityFromScore(score: number): Severity {
  if (score >= 15) return Severity.Critical;
  if (score >= 10) return Severity.High;
  if (score >= 5) return Severity.Medium;
  return Severity.Low;
}

export function suggestSeverity(probability: number, consequence: number, detectedLabels: string[] = []): {
  score: number;
  severity: Severity;
  reason: string;
} {
  const score = riskScore(probability, consequence);
  let severity = severityFromScore(score);
  let reason = `Probabilité ${probability} × conséquence ${consequence} = ${score}`;
  const floor = detectedLabels.includes('fire') ? Severity.High : detectedLabels.includes('smoke') ? Severity.Medium : null;
  if (floor && ORDER.indexOf(severity) < ORDER.indexOf(floor)) {
    severity = floor;
    reason += ` ; relevé à « ${floor} » (${floor === Severity.High ? 'flammes' : 'fumée'} détectées)`;
  }
  return { score, severity, reason };
}
