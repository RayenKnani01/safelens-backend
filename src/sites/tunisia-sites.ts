import { SiteKind } from './site.schema';

/**
 * Sites pétroliers et gaziers de Tunisie (données publiques), pour la démo et le choix du site sur carte.
 * Positions WGS 84 : « exact » quand la source le dit, sinon centre approximatif à corriger par l'administrateur.
 */
export interface SiteSeed {
  name: string;
  code: string;
  kind: SiteKind;
  location: string;
  operator?: string;
  lat: number;
  lng: number;
  approximate: boolean;
  source: string;
}

const GEM = 'Global Energy Monitor (gem.wiki)';

export const TUNISIA_SITES: SiteSeed[] = [
  { name: 'Champ d’El Borma', code: 'EBM', kind: SiteKind.Field, location: 'Tataouine (frontière algérienne)', operator: 'SITEP',
    lat: 31.704, lng: 9.254, approximate: true, source: 'Aéroport d’El Borma (Wikipédia), à côté du champ' },
  { name: 'Champ de Nawara', code: 'NWR', kind: SiteKind.Field, location: 'Tataouine (sud)', operator: 'OMV / ETAP',
    lat: 31.3, lng: 9.5, approximate: true, source: 'Position indicative : sud du gouvernorat de Tataouine' },
  { name: 'Champ de Chouech Es Saida', code: 'CES', kind: SiteKind.Field, location: 'Tataouine', operator: 'Serinius',
    lat: 31.0337, lng: 9.4235, approximate: true, source: GEM },
  { name: 'Champ de Sabria', code: 'SBR', kind: SiteKind.Field, location: 'Kébili', operator: 'Serinius / ETAP',
    lat: 33.331, lng: 8.5788, approximate: true, source: GEM },
  { name: 'Champ d’Ezzaouia', code: 'EZZ', kind: SiteKind.Field, location: 'Zarzis, Médenine', operator: 'Maretap / ETAP',
    lat: 33.536648, lng: 11.058075, approximate: false, source: 'IndustryAbout' },
  { name: 'Champ de Sidi El Itayem', code: 'SEI', kind: SiteKind.Field, location: 'Sfax (25 km au nord-ouest)', operator: 'CFTP',
    lat: 34.9, lng: 10.58, approximate: true, source: 'Position indicative : 25 km au nord-ouest de Sfax' },
  { name: 'Champ d’Ashtart (offshore)', code: 'ASH', kind: SiteKind.Offshore, location: 'Golfe de Gabès, 80 km au sud-est de Sfax', operator: 'SEREPT',
    lat: 34.283, lng: 11.383, approximate: true, source: 'Terminal pétrolier d’Ashtart (Wikipédia, Golfe de Gabès)' },
  { name: 'Champ de Miskar (offshore)', code: 'MSK', kind: SiteKind.Offshore, location: 'Golfe de Gabès', operator: 'ETAP',
    lat: 34.4665, lng: 11.7989, approximate: true, source: GEM },
  { name: 'Champ d’Hasdrubal (offshore)', code: 'HSD', kind: SiteKind.Offshore, location: 'Golfe de Gabès, au large de Sfax', operator: 'ETAP',
    lat: 34.16, lng: 11.59, approximate: false, source: GEM },
  { name: 'Terminal de La Skhira', code: 'SKH', kind: SiteKind.Terminal, location: 'La Skhira, Sfax',
    lat: 34.3, lng: 10.1, approximate: true, source: 'Position indicative : port de La Skhira' },
  { name: 'Usine de traitement de gaz de Gabès', code: 'GTP', kind: SiteKind.Plant, location: 'Ghannouch, Gabès', operator: 'OMV / ETAP',
    lat: 33.93, lng: 10.07, approximate: true, source: 'Position indicative : zone industrielle de Ghannouch' },
  { name: 'Raffinerie de Bizerte (STIR)', code: 'STIR', kind: SiteKind.Refinery, location: 'Zarzouna, Bizerte', operator: 'STIR',
    lat: 37.25, lng: 9.87, approximate: true, source: 'Position indicative : Zarzouna' },
  { name: 'Siège ETAP', code: 'HQ', kind: SiteKind.Office, location: 'Tunis', operator: 'ETAP',
    lat: 36.82, lng: 10.18, approximate: true, source: 'Position indicative : centre de Tunis' },
];
