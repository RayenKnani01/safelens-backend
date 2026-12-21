import { riskScore, severityFromScore, suggestSeverity } from '../src/incidents/ai/risk-matrix';

describe('risk matrix', () => {
  it.each([
    [1, 1, 'low'], [2, 2, 'low'], [1, 5, 'medium'], [3, 3, 'medium'],
    [2, 5, 'high'], [3, 4, 'high'], [3, 5, 'critical'], [5, 5, 'critical'],
  ])('P%i × C%i → %s', (p, c, sev) => {
    expect(severityFromScore(riskScore(p, c))).toBe(sev);
  });

  it('clamps out-of-range values', () => {
    expect(riskScore(9, 0)).toBe(5);
    expect(riskScore(2.6, 3.2)).toBe(9);
  });

  it('never rates visible flames below high, nor smoke below medium', () => {
    expect(suggestSeverity(1, 2, ['fire']).severity).toBe('high');
    expect(suggestSeverity(1, 2, ['smoke']).severity).toBe('medium');
    expect(suggestSeverity(5, 5, ['smoke']).severity).toBe('critical');
    expect(suggestSeverity(1, 2, ['fire']).reason).toContain('flammes');
  });
});
