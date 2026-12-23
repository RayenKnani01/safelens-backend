import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcryptjs';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Role } from '../common/role.enum';
import { SettingsService } from '../settings/settings.service';
import { SitesService } from '../sites/sites.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { User, UserDocument } from './user.schema';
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
    const email = dto.email.trim().toLowerCase();
    if (await this.findByEmail(email)) throw new ConflictException('Cet email existe déjà');
    const siteIds = await this.checkSites(dto.siteIds ?? (dto.siteId ? [dto.siteId] : []));
    return this.users.create({
      fullName: dto.fullName,
      email,
      passwordHash: await UsersService.hash(dto.password),
      role: dto.role ?? Role.Inspector,
      siteId: siteIds[0] ?? null,
      siteIds,
      language: dto.language ?? 'fr',
    });
  }

  async update(id: string, dto: UpdateUserDto): Promise<UserDocument> {
    const user = await this.findById(id);
    if (!user) throw new NotFoundException('Utilisateur introuvable');
    const { siteId, siteIds, ...rest } = dto;
    Object.assign(user, rest);
    const wanted = siteIds ?? (siteId ? [siteId] : undefined);
    if (wanted) {
      user.siteIds = await this.checkSites(wanted);
      user.siteId = user.siteIds[0] ?? null;
    }
    return user.save();
  }

  /** Sites existants et en nombre permis. */
  private async checkSites(ids: string[]): Promise<Types.ObjectId[]> {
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
