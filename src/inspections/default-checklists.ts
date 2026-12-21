/** Checklists proposées au premier démarrage (modifiables ensuite). */
export const DEFAULT_CHECKLISTS = [
  {
    name: 'Port des EPI',
    description: 'Contrôle des équipements de protection individuelle sur la zone de travail.',
    items: [
      { key: 'casque', text: 'Tous les agents portent un casque', severity: 'medium' },
      { key: 'gilet', text: 'Gilets haute visibilité portés', severity: 'low' },
      { key: 'chaussures', text: 'Chaussures de sécurité portées', severity: 'medium' },
      { key: 'lunettes', text: 'Lunettes de protection lors des travaux à risque', severity: 'medium' },
      { key: 'h2s', text: 'Détecteur H2S personnel porté et testé', severity: 'high' },
    ],
  },
  {
    name: 'Travaux à chaud (permis de feu)',
    description: 'Avant et pendant un soudage, meulage ou découpage.',
    items: [
      { key: 'permis', text: 'Permis de feu signé et affiché', severity: 'high' },
      { key: 'gaz', text: 'Mesure de gaz faite avant le début des travaux', severity: 'critical' },
      { key: 'extincteur', text: 'Extincteur adapté à moins de 10 m', severity: 'high' },
      { key: 'balisage', text: 'Zone balisée et combustibles éloignés', severity: 'medium' },
      { key: 'surveillant', text: 'Surveillant incendie présent', severity: 'high' },
    ],
  },
  {
    name: 'Stockage d’hydrocarbures',
    description: 'Parc de stockage, bacs et rétentions.',
    items: [
      { key: 'retention', text: 'Cuvettes de rétention propres et vides', severity: 'medium' },
      { key: 'fuites', text: 'Aucune fuite visible sur bacs, vannes et brides', severity: 'high' },
      { key: 'signalisation', text: 'Signalisation des produits en place', severity: 'low' },
      { key: 'kit', text: 'Kit antipollution complet et accessible', severity: 'medium' },
      { key: 'terre', text: 'Mises à la terre des bacs en bon état', severity: 'high' },
    ],
  },
];
