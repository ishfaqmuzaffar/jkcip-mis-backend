import { AccessLevel, Prisma, UserRole } from '@prisma/client';

/**
 * The signed-in user as attached to each request by JwtStrategy.validate().
 * It is re-read from the database on every request, so a change of access
 * level, district or status takes effect immediately.
 */
export interface RequestUser {
  userId: number;
  email: string;
  role: UserRole;
  fullName: string;
  accessLevel: AccessLevel;
  district: string | null;
  piu: string | null;
}

/**
 * JKCIP's tiers (RFP: Village/FPO -> District -> PIU -> PMU):
 *  - PMU:            the whole project
 *  - PIU:            applications handled by its implementing agency
 *  - DISTRICT/FIELD: its own district
 * A user whose tier needs a district/PIU but has none configured sees nothing,
 * rather than everything.
 */
const NOTHING = { id: -1 } as const;

export function isProjectWide(user?: RequestUser): boolean {
  return !user || user.accessLevel === AccessLevel.PMU;
}

export function beneficiaryScope(user?: RequestUser): Prisma.BeneficiaryWhereInput {
  if (isProjectWide(user)) return {};
  if (user!.accessLevel === AccessLevel.PIU) return user!.piu ? { agency: user!.piu } : NOTHING;
  return user!.district ? { district: user!.district } : NOTHING;
}

/** Same rule as beneficiaryScope, as a SQL condition for raw aggregate queries. */
export function beneficiaryScopeSql(user?: RequestUser, alias?: string): Prisma.Sql {
  if (isProjectWide(user)) return Prisma.sql`TRUE`;
  const col = (name: string) => Prisma.raw(alias ? `${alias}."${name}"` : `"${name}"`);
  if (user!.accessLevel === AccessLevel.PIU) {
    return user!.piu ? Prisma.sql`${col('agency')} = ${user!.piu}` : Prisma.sql`FALSE`;
  }
  return user!.district ? Prisma.sql`${col('district')} = ${user!.district}` : Prisma.sql`FALSE`;
}

export function projectScope(user?: RequestUser): Prisma.ProjectWhereInput {
  if (isProjectWide(user)) return {};
  if (user!.accessLevel === AccessLevel.PIU) return user!.piu ? { department: user!.piu } : NOTHING;
  return user!.district ? { district: user!.district } : NOTHING;
}

export function approvalScope(user?: RequestUser): Prisma.ApprovalWhereInput {
  if (isProjectWide(user)) return {};
  if (user!.accessLevel === AccessLevel.PIU) return user!.piu ? { department: user!.piu } : NOTHING;
  return user!.district ? { project: { district: user!.district } } : NOTHING;
}

export function awpbScope(user?: RequestUser): Prisma.AWPBWhereInput {
  if (isProjectWide(user)) return {};
  if (user!.accessLevel === AccessLevel.PIU) return user!.piu ? { department: user!.piu } : NOTHING;
  return user!.district ? { district: user!.district } : NOTHING;
}

/** Same rule as projectScope, nested through SecapScreening's project relation. */
export function secapScope(user?: RequestUser): Prisma.SecapScreeningWhereInput {
  if (isProjectWide(user)) return {};
  if (user!.accessLevel === AccessLevel.PIU) return user!.piu ? { project: { department: user!.piu } } : NOTHING;
  return user!.district ? { project: { district: user!.district } } : NOTHING;
}

/** Short human label, e.g. "Budgam district" or "PIU: Department of Agriculture Kashmir (DoAK)". */
export function scopeLabel(user?: RequestUser): string {
  if (isProjectWide(user)) return 'All of JKCIP (PMU)';
  if (user!.accessLevel === AccessLevel.PIU) return `PIU: ${user!.piu ?? 'not set'}`;
  const tier = user!.accessLevel === AccessLevel.FIELD ? 'field' : 'district';
  return `${user!.district ?? 'No district set'} (${tier})`;
}
