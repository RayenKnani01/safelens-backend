import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { StorageService } from '../storage/storage.service';
import { cleanPhoto, PHOTO_MAX_SIDE } from './photo';
import { photoVersion, UserDocument } from './user.schema';
import { UsersService } from './users.service';

/** Photo de profil : facultative, visible par toute personne connectée. */
@Injectable()
export class ProfilePhotosService {
  constructor(
    private readonly users: UsersService,
    private readonly storage: StorageService,
  ) {}

  async set(user: UserDocument, file?: { buffer: Buffer }): Promise<UserDocument> {
    if (!file?.buffer?.length) throw new BadRequestException('Aucun fichier reçu (champ « file »)');
    const photo = cleanPhoto(file.buffer);
    if (!photo) throw new BadRequestException('Choisissez une image JPEG ou PNG valide.');
    if (Math.max(photo.width, photo.height) > PHOTO_MAX_SIDE) throw new BadRequestException(`Image trop grande (max ${PHOTO_MAX_SIDE} × ${PHOTO_MAX_SIDE} pixels)`);
    const key = `profiles/${user._id}/${randomUUID()}.${photo.ext}`;
    await this.storage.put(key, photo.data);
    try {
      await this.replace(user, key);
    } catch (e) {
      await this.storage.delete(key);
      throw e;
    }
    return this.users.get(String(user._id));
  }

  async remove(user: UserDocument): Promise<UserDocument> {
    await this.replace(user, '');
    return this.users.get(String(user._id));
  }

  /** L'ancien fichier ne part qu'une fois le compte à jour : jamais de compte qui pointe vers rien. */
  async replace(user: UserDocument, key: string): Promise<void> {
    const old = (await this.users.findById(String(user._id)))?.photoKey;
    await this.users.patch(user._id, { photoKey: key });
    if (old && old !== key) await this.storage.delete(old);
  }

  async open(id: string) {
    const user = await this.users.get(id);
    if (!user.photoKey) throw new NotFoundException('Pas de photo');
    const { stream, size } = await this.storage.read(user.photoKey);
    return { stream, size, mimeType: user.photoKey.endsWith('.png') ? 'image/png' : 'image/jpeg', version: photoVersion(user.photoKey) };
  }
}
