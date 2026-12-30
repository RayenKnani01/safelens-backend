import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { Role } from '../common/role.enum';
import { SettingsService } from '../settings/settings.service';
import { SitesService } from '../sites/sites.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { AccountStatus, isUsable, User, UserDocument, userSiteIds } from './user.schema';
import { UserMap } from './users.lookup';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly sites: SitesService,
    private readonly settings: SettingsService,
  ) {}

  static hash(password: string) {
    return bcrypt.hash(password, 10);
  }

  static verify(password: string, hash: string) {
    return bcrypt.compare(password, hash);
  }

  findByEmail(email: string): Promise<UserDocument | null> {
    return this.users.findOne({ email: email.trim().toLowerCase() }).exec();
  }

  async findById(id: string): Promise<UserDocument | null> {
    if (!isValidObjectId(id)) return null;
    return this.users.findById(id).exec();
  }

  /** Tous les comptes, sauf les supprimés. */
  list(role?: Role): Promise<UserDocument[]> {
    return this.users.find({ status: { $ne: AccountStatus.Deleted }, ...(role ? { role } : {}) }).sort({ createdAt: 1 }).exec();
  }

  async create(dto: CreateUserDto): Promise<UserDocument> {
    return this.add({ ...dto, passwordHash: await UsersService.hash(dto.password) });
  }

  /** Crée un compte dans n'importe quel état (demande, invitation, compte actif). */
  async add(input: Omit<CreateUserDto, 'password'> & Pick<User, 'passwordHash'> & Partial<Pick<User, 'status' | 'isActive' | 'emailVerifiedAt' | 'requestNote'>>): Promise<UserDocument> {
    const email = input.email.trim().toLowerCase();
    if (await this.findByEmail(email)) throw new ConflictException('Cet email existe déjà');
    const siteIds = await this.checkSites(input.siteIds ?? (input.siteId ? [input.siteId] : []));
    return this.users.create({
      fullName: input.fullName.trim(),
      email,
      passwordHash: input.passwordHash,
      role: input.role ?? Role.Inspector,
      siteId: siteIds[0] ?? null,
      siteIds,
      language: input.language ?? 'fr',
      status: input.status ?? AccountStatus.Active,
      isActive: input.isActive ?? true,
      emailVerifiedAt: input.emailVerifiedAt ?? null,
      requestNote: input.requestNote ?? '',
    });
  }

  /**
   * Supprime un compte. Une demande ou une invitation disparaît tout à fait. Un compte qui a servi perd son adresse,
   * son mot de passe et ses accès ; son nom reste, car un rapport ou un permis doit toujours dire qui l'a signé.
   */
  async remove(user: UserDocument): Promise<void> {
    if ([AccountStatus.Pending, AccountStatus.Invited, AccountStatus.Rejected].includes(user.status)) {
      await this.users.deleteOne({ _id: user._id }).exec();
      return;
    }
    if (user.role === Role.Admin && isUsable(user)) await this.assertNotLastAdmin(user);
    await this.patch(user._id, {
      status: AccountStatus.Deleted, isActive: false, deletedAt: new Date(),
      // Adresse impossible : l'ancienne redevient libre pour un nouveau compte.
      email: `supprime-${String(user._id)}@safelens.invalid`, emailVerifiedAt: null, passwordHash: await UsersService.hash(randomBytes(32).toString('hex')),
      totpSecret: '', totpEnabledAt: null, recoveryHashes: [], siteId: null, siteIds: [], requestNote: '', photoKey: '',
    });
  }

  async get(id: string): Promise<UserDocument> {
    const user = await this.findById(id);
    if (!user || user.status === AccountStatus.Deleted) throw new NotFoundException('Utilisateur introuvable');
    return user;
  }

  /** Mise à jour directe et atomique (connexion, code consommé…). Rend vrai si le compte correspondait au filtre. */
  async patch(id: Types.ObjectId, set: Partial<User>, where: FilterQuery<User> = {}): Promise<boolean> {
    const r = await this.users.updateOne({ ...where, _id: id }, { $set: set }).exec();
    return r.matchedCount > 0;
  }

  /** La plateforme garde toujours au moins un administrateur qui peut se connecter. */
  private async assertNotLastAdmin(user: UserDocument) {
    const others = (await this.list(Role.Admin)).filter((u) => String(u._id) !== String(user._id) && isUsable(u));
    if (!others.length) throw new BadRequestException('Impossible : c’est le seul administrateur actif.');
  }

  async update(id: string, dto: UpdateUserDto): Promise<UserDocument> {
    const user = await this.get(id);
    if (dto.isActive && user.status !== AccountStatus.Active) throw new BadRequestException('Validez la demande ou l’invitation avant d’activer ce compte.');
    if (user.role === Role.Admin && isUsable(user) && (dto.isActive === false || (dto.role && dto.role !== Role.Admin))) await this.assertNotLastAdmin(user);
    const { siteId, siteIds, email: wantedEmail, ...rest } = dto;
    if (rest.fullName !== undefined) rest.fullName = rest.fullName.trim();
    const email = wantedEmail?.trim().toLowerCase();
    if (email && email !== user.email) {
      if (user.status !== AccountStatus.Active) throw new BadRequestException('Pour corriger l’adresse, annulez cette invitation et recommencez.');
      if (await this.findByEmail(email)) throw new ConflictException('Cet email existe déjà');
      user.email = email;
      user.emailVerifiedAt = null; // vérifiée au premier code reçu à cette adresse
    }
    // Seuls les champs envoyés changent (une clé « undefined » effacerait la valeur, et Mongoose refuserait tout).
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (user as any)[k] = v;
    const wanted = siteIds ?? (siteId ? [siteId] : undefined);
    if (wanted) {
      user.siteIds = await this.checkSites(wanted, userSiteIds(user));
      user.siteId = user.siteIds[0] ?? null;
    }
    return user.save().catch((e) => {
      if ((e as { code?: number }).code === 11000) throw new ConflictException('Cet email existe déjà');
      throw e;
    });
  }

  /** Sites existants et en nombre permis. [had] : déjà les siens ; il les garde même si l'un d'eux a fermé. */
  async checkSites(ids: string[], had: string[] = []): Promise<Types.ObjectId[]> {
    if (!ids.length) return [];
    const { maxSitesPerUser } = await this.settings.get();
    if (ids.length > maxSitesPerUser) throw new BadRequestException(`Maximum ${maxSitesPerUser} site(s) par personne`);
    for (const id of ids) if (!had.includes(id) && !(await this.sites.exists(id))) throw new BadRequestException('Site inconnu ou désactivé');
    return ids.map((id) => new Types.ObjectId(id));
  }

  /** Noms des utilisateurs, pour afficher déclarants et historique. */
  async lookup(ids: Iterable<string>): Promise<UserMap> {
    const unique = [...new Set([...ids].filter((id) => isValidObjectId(id)))];
    const map: UserMap = new Map();
    if (!unique.length) return map;
    const users = await this.users.find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } }).exec();
    for (const u of users) map.set(String(u._id), { id: String(u._id), fullName: u.fullName });
    return map;
  }

  async setPassword(user: UserDocument, password: string): Promise<void> {
    user.passwordHash = await UsersService.hash(password);
    await user.save();
  }
}
