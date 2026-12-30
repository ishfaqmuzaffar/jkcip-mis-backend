import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { AccessLevel, UserRole, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { RequestUser } from '../common/access-scope';

export const JK_DISTRICTS = [
  'Anantnag', 'Bandipora', 'Baramulla', 'Budgam', 'Doda', 'Ganderbal', 'Jammu', 'Kathua',
  'Kishtwar', 'Kulgam', 'Kupwara', 'Poonch', 'Pulwama', 'Rajouri', 'Ramban', 'Reasi',
  'Samba', 'Shopian', 'Srinagar', 'Udhampur',
];

// Fields safe to return to clients (never the password hash or lockout internals).
const PUBLIC_FIELDS = {
  id: true,
  fullName: true,
  email: true,
  role: true,
  status: true,
  department: true,
  phone: true,
  accessLevel: true,
  district: true,
  piu: true,
  mustChangePassword: true,
  lastLoginAt: true,
  lockedUntil: true,
  createdAt: true,
  mfaEnabled: true,
} as const;

type UserInput = {
  fullName?: string;
  email?: string;
  password?: string;
  role?: UserRole;
  department?: string;
  phone?: string;
  accessLevel?: AccessLevel;
  district?: string | null;
  piu?: string | null;
  mustChangePassword?: boolean;
};

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** A district/field user needs a district, a PIU user needs a PIU; other fields are cleared. */
  private normalizeScope(data: UserInput, current?: { accessLevel: AccessLevel; district: string | null; piu: string | null }) {
    const level = data.accessLevel ?? current?.accessLevel ?? AccessLevel.PMU;
    let district = data.district !== undefined ? data.district || null : current?.district ?? null;
    let piu = data.piu !== undefined ? data.piu || null : current?.piu ?? null;
    if (level === AccessLevel.DISTRICT || level === AccessLevel.FIELD) {
      if (!district) throw new BadRequestException('Choose a district for district and field users');
      if (!JK_DISTRICTS.includes(district)) throw new BadRequestException(`Unknown district "${district}"`);
      piu = null;
    } else if (level === AccessLevel.PIU) {
      if (!piu) throw new BadRequestException('Choose the implementing agency (PIU) for PIU users');
      district = null;
    } else {
      district = null;
      piu = null;
    }
    return { accessLevel: level, district, piu };
  }

  private checkRoleChange(actor: RequestUser | undefined, role?: UserRole) {
    if (role === UserRole.SUPER_ADMIN && actor && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only a super admin can grant the super admin role');
    }
  }

  async create(data: UserInput & { fullName: string; email: string; password: string }, actor?: RequestUser) {
    this.checkRoleChange(actor, data.role);
    return this.prisma.user.create({
      data: {
        fullName: data.fullName,
        email: data.email.trim().toLowerCase(),
        password: data.password,
        role: data.role || UserRole.VIEWER,
        department: data.department,
        phone: data.phone,
        mustChangePassword: data.mustChangePassword ?? true,
        ...this.normalizeScope(data),
      },
      select: PUBLIC_FIELDS,
    });
  }

  async findAll() {
    return this.prisma.user.findMany({ orderBy: { id: 'desc' }, select: PUBLIC_FIELDS });
  }

  async getSummary() {
    const [roles, departments, levels] = await Promise.all([
      this.prisma.user.groupBy({ by: ['role'], _count: { role: true } }),
      this.prisma.user.groupBy({ by: ['department'], _count: { department: true } }),
      this.prisma.user.groupBy({ by: ['accessLevel'], _count: { accessLevel: true } }),
    ]);
    return {
      roles: roles.map((item) => ({ role: item.role, count: item._count.role })),
      departments: departments.map((item) => ({ department: item.department || 'Unassigned', count: item._count.department })),
      accessLevels: levels.map((item) => ({ accessLevel: item.accessLevel, count: item._count.accessLevel })),
    };
  }

  /** Choices for the user form: the 20 districts and the implementing agencies (PIUs) seen in the data. */
  async getScopeOptions() {
    const rows = await this.prisma.beneficiary.groupBy({
      by: ['agency'], where: { agency: { not: null } }, _count: { _all: true }, orderBy: { agency: 'asc' },
    });
    return {
      accessLevels: Object.values(AccessLevel),
      districts: JK_DISTRICTS,
      pius: rows.map((r) => ({ name: r.agency as string, applications: r._count._all })),
    };
  }

  async findByEmail(email: string) {
    return this.prisma.user.findFirst({ where: { email: { equals: email.trim(), mode: 'insensitive' } } });
  }

  async findById(id: number) {
    return this.prisma.user.findUnique({ where: { id }, select: PUBLIC_FIELDS });
  }

  async update(id: number, data: UserInput, actor?: RequestUser) {
    const current = await this.prisma.user.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('User not found');
    this.checkRoleChange(actor, data.role);
    if (current.role === UserRole.SUPER_ADMIN && actor && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only a super admin can change a super admin account');
    }
    return this.prisma.user.update({
      where: { id },
      data: {
        fullName: data.fullName,
        role: data.role,
        department: data.department,
        phone: data.phone,
        ...this.normalizeScope(data, current),
      },
      select: PUBLIC_FIELDS,
    });
  }

  async updateStatus(id: number, status: UserStatus, actor?: RequestUser) {
    if (actor && actor.userId === id && status !== UserStatus.ACTIVE) {
      throw new BadRequestException('You cannot deactivate your own account');
    }
    return this.prisma.user.update({ where: { id }, data: { status }, select: PUBLIC_FIELDS });
  }

  /** Admin sets a temporary password; the user must change it at next sign-in. Also clears any lockout. */
  async resetPassword(id: number, temporaryPassword: string, actor?: RequestUser) {
    const current = await this.prisma.user.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('User not found');
    if (current.role === UserRole.SUPER_ADMIN && actor && actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only a super admin can reset a super admin password');
    }
    return this.prisma.user.update({
      where: { id },
      data: {
        password: await bcrypt.hash(temporaryPassword, 10),
        mustChangePassword: true,
        passwordChangedAt: new Date(),
        failedLoginCount: 0,
        lockedUntil: null,
      },
      select: PUBLIC_FIELDS,
    });
  }
}
