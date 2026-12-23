import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcryptjs';
import { FilterQuery, isValidObjectId, Model, Types } from 'mongoose';
import { Role } from '../common/role.enum';
import { SettingsService } from '../settings/settings.service';
import { SitesService } from '../sites/sites.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { AccountStatus, isUsable, User, UserDocument } from './user.schema';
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

  list(role?: Role): Promise<UserDocument[]> {
    return this.users.find(role ? { role } : {}).sort({ createdAt: 1 }).exec();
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

  /** Supprime un compte qui n'a jamais servi ; les autres sont désactivés, car l'historique les cite. */
  async remove(user: UserDocument): Promise<void> {
    if (![AccountStatus.Pending, AccountStatus.Invited, AccountStatus.Rejected].includes(user.status)) {
      throw new BadRequestException('Ce compte a déjà servi : désactivez-le au lieu de le supprimer.');
    }
    await this.users.deleteOne({ _id: user._id }).exec();
  }

  async get(id: string): Promise<UserDocument> {
    const user = await this.findById(id);
    if (!user) throw new NotFoundException('Utilisateur introuvable');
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
    const { siteId, siteIds, ...rest } = dto;
    // Seuls les champs envoyés changent (une clé « undefined » effacerait la valeur, et Mongoose refuserait tout).
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (user as any)[k] = v;
    const wanted = siteIds ?? (siteId ? [siteId] : undefined);
    if (wanted) {
      user.siteIds = await this.checkSites(wanted);
      user.siteId = user.siteIds[0] ?? null;
    }
    return user.save();
  }

  /** Sites existants et en nombre permis. */
  async checkSites(ids: string[]): Promise<Types.ObjectId[]> {
    if (!ids.length) return [];
    const { maxSitesPerUser } = await this.settings.get();
    if (ids.length > maxSitesPerUser) throw new BadRequestException(`Maximum ${maxSitesPerUser} site(s) par personne`);
    for (const id of ids) if (!(await this.sites.exists(id))) throw new BadRequestException('Site inconnu ou désactivé');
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
