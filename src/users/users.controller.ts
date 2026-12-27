import { Body, Controller, Get, Param, ParseEnumPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators';
import { Role } from '../common/role.enum';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { ThrottleService } from '../security/throttle.service';
import { isUsable, toAdminResponse, userSiteIds } from './user.schema';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly throttle: ThrottleService,
  ) {}

  @ApiQuery({ name: 'role', enum: Role, required: false })
  @Get()
  async list(@Query('role', new ParseEnumPipe(Role, { optional: true })) role?: Role) {
    const [users, locked] = await Promise.all([this.users.list(role), this.throttle.lockedEmails()]);
    return users.map((u) => toAdminResponse(u, locked.get(u.email) ?? null));
  }

  /** Personnes à qui confier une action corrective (superviseur, responsable HSE). */
  @Roles(Role.Supervisor, Role.HseManager, Role.Admin)
  @Get('assignees')
  async assignees() {
    const roles = [Role.Inspector, Role.Supervisor, Role.HseManager];
    return (await this.users.list())
      .filter((u) => isUsable(u) && roles.includes(u.role))
      .map((u) => ({ id: String(u._id), fullName: u.fullName, role: u.role, siteIds: userSiteIds(u) }));
  }

  @Post()
  async create(@Body() dto: CreateUserDto) {
    return toAdminResponse(await this.users.create(dto));
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateUserDto) {
    return toAdminResponse(await this.users.update(id, dto));
  }
}
