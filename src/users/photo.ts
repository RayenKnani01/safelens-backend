/** Photo de profil : contrôle et nettoyage d'une image reçue, sans bibliothèque. */

export const PHOTO_MAX_BYTES = 3 * 1024 * 1024;
/** L'application et le site envoient 512 × 512. Au-delà de 2048, une petite image pourrait saturer un téléphone à l'affichage. */
export const PHOTO_MAX_SIDE = 2048;

export interface CleanPhoto { data: Buffer; ext: 'jpg' | 'png'; width: number; height: number }

/**
 * Rend la même image sans ses informations cachées (position GPS, appareil, date, miniature, vidéo ajoutée à la fin),
 * ou null si ce n'est pas un JPEG ou un PNG lisible.
 */
export function cleanPhoto(buf: Buffer): CleanPhoto | null {
  try {
    return buf[0] === 0xff && buf[1] === 0xd8 ? cleanJpeg(buf) : buf.subarray(0, 8).equals(PNG) ? cleanPng(buf) : null;
  } catch {
    return null; // fichier coupé : une lecture dépasse la fin
  }
}

function cleanJpeg(buf: Buffer): CleanPhoto | null {
  const keep: Buffer[] = [buf.subarray(0, 2)];
  let width = 0, height = 0, pixels = false, i = 2;
  for (;;) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; } // octet de remplissage
    if (marker === 0xd9) break; // fin de l'image ; ce qui suit (vidéo d'une photo animée…) n'en fait pas partie
    const size = buf.readUInt16BE(i + 2);
    if (size < 2 || i + 2 + size > buf.length) return null;
    const segment = buf.subarray(i, i + 2 + size);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      height = buf.readUInt16BE(i + 5);
      width = buf.readUInt16BE(i + 7);
    }
    // Gardés : JFIF (E0), profil de couleur (E2), codage Adobe (EE). Retirés : EXIF, XMP, fabricant, commentaires.
    const hidden = marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xee && !(marker === 0xe2 && segment.includes('ICC_PROFILE')));
    if (!hidden) keep.push(segment);
    i += 2 + size;
    if (marker !== 0xda) continue;
    // Données d'un passage : FF y est suivi de 00 ou d'un repère D0 à D7 ; autre chose annonce le segment suivant.
    pixels = true;
    const start = i;
    while (i < buf.length - 1 && !(buf[i] === 0xff && buf[i + 1] !== 0 && !(buf[i + 1] >= 0xd0 && buf[i + 1] <= 0xd7))) i++;
    if (i >= buf.length - 1) return null; // coupé
    keep.push(buf.subarray(start, i));
  }
  if (!pixels || !width || !height) return null;
  keep.push(Buffer.from([0xff, 0xd9]));
  return { data: Buffer.concat(keep), ext: 'jpg', width, height };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM', 'iCCP', 'sBIT']);

function cleanPng(buf: Buffer): CleanPhoto | null {
  const keep: Buffer[] = [PNG];
  let width = 0, height = 0, pixels = false, i = 8;
  for (;;) {
    const size = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const next = i + 12 + size;
    if (next > buf.length) return null;
    if (type === 'IHDR') { width = buf.readUInt32BE(i + 8); height = buf.readUInt32BE(i + 12); }
    if (type === 'IDAT') pixels = true;
    if (PNG_KEEP.has(type)) keep.push(buf.subarray(i, next));
    i = next;
    if (type === 'IEND') break;
  }
  return width && height && pixels ? { data: Buffer.concat(keep), ext: 'png', width, height } : null;
}
