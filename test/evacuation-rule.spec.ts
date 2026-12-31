import { dangerToEvacuate, exitsNear } from '../src/incidents/ai/evacuation-rule';

const ask = (o: Partial<Parameters<typeof dangerToEvacuate>[0]>) => dangerToEvacuate({ type: 'fire', severity: 'critical', labels: [], said: 'il y a le feu au bac 3', written: '', ...o });

describe('Règle d’évacuation automatique', () => {
  it('vide le site pour un danger qui s’étend, pas pour les autres, même critiques', () => {
    expect(ask({})).toBe('fire');
    expect(ask({ type: 'smoke', severity: 'high', said: 'beaucoup de fumée' })).toBe('fire');
    for (const type of ['ppe', 'fall', 'electrical', 'spill', 'near_miss', 'other']) expect(ask({ type })).toBeNull();
    for (const severity of ['low', 'medium', null]) expect(ask({ severity })).toBeNull();
  });

  it('reconnaît le gaz dans les trois langues ; une fuite d’huile seulement si elle est critique', () => {
    for (const said of ['fuite de gaz près du compresseur', 'gas leak on the line', 'فما ڨاز يهرب', 'تسرب غاز']) expect(ask({ type: 'leak', severity: 'high', said })).toBe('gas');
    expect(ask({ type: 'leak', severity: 'high', said: 'fuite', written: 'Fuite de H2S au manifold' })).toBe('gas');
    expect(ask({ type: 'leak', severity: 'high', said: 'fuite d’huile sur la pompe' })).toBeNull();
    expect(ask({ type: 'leak', severity: 'critical', said: 'grosse fuite d’huile' })).toBe('other');
  });

  it('reconnaît du gaz qui s’échappe même mal rangé par l’analyse, pas une bouteille de gaz', () => {
    for (const said of ['forte odeur de gaz près du compresseur', 'there is a gas leak', 'ريحة غاز قوية']) for (const type of ['smoke', 'other', 'spill']) expect([said, type, ask({ said, type, severity: 'high' })]).toEqual([said, type, 'gas']);
    expect(ask({ type: 'other', said: 'une bouteille de gaz est mal attachée' })).toBeNull();
    expect(ask({ type: 'ppe', said: 'sans masque malgré une odeur de gaz' })).toBeNull();
    expect(ask({ type: 'smoke', said: 'fumée noire au-dessus du bac' })).toBe('fire');
  });

  it('sans note vocale, demande une flamme ou une fumée nette sur la photo', () => {
    const photo = (label: string, confidence: number) => ask({ said: '', labels: [{ label, confidence }] });
    expect(photo('fire', 0.8)).toBe('fire');
    expect(photo('fire', 0.35)).toBeNull();
    expect(photo('no_helmet', 0.9)).toBeNull();
  });

  it('ne fait pas évacuer pour un danger passé ou un exercice, mais oui s’il n’est pas maîtrisé', () => {
    for (const said of ['le feu est éteint', 'incendie maîtrisé', 'hier il y a eu un feu', 'fire is under control', 'juste un exercice incendie', 'النار البارح']) expect([said, ask({ said })]).toEqual([said, null]);
    for (const said of ['le feu n’est pas éteint', 'pas encore maîtrisé', 'fire is not under control']) expect([said, ask({ said })]).toEqual([said, 'fire']);
  });

  it('ferme les issues trop proches du danger et en laisse toujours une', () => {
    const plan = { width: 2600, height: 1574 }, a = { x: 0.28, y: 0.8 }, b = { x: 0.69, y: 0.65 }, c = { x: 0.29, y: 0.26 };
    expect(exitsNear(plan, [a, b, c], { x: 0.3, y: 0.7 })).toEqual([a]);
    expect(exitsNear(plan, [a, b, c], null)).toEqual([]);
    expect(exitsNear(plan, [a, { x: 0.33, y: 0.8 }], { x: 0.28, y: 0.78 })).toEqual([a]); // toutes trop près : la plus loin reste ouverte
    expect(exitsNear(plan, [a], { x: 0.28, y: 0.8 })).toEqual([]);
  });
});
