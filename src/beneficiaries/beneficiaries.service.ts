import { Injectable, ConflictException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { AccessLevel, BeneficiaryStatus, ApplicationStatus, BeneficiaryCategory, Prisma } from '@prisma/client';
import { RequestUser, beneficiaryScope, beneficiaryScopeSql, isProjectWide } from '../common/access-scope';
import { aadhaarColumns, hashAadhaar, normalizeAadhaar, stripAadhaar } from '../common/aadhaar';

// District code map for UHID generation
export const DISTRICT_CODES: Record<string, string> = {
  'Srinagar': 'SRN', 'Baramulla': 'BRM', 'Budgam': 'BDG',
  'Anantnag': 'ANT', 'Kulgam': 'KLG', 'Pulwama': 'PLW',
  'Shopian': 'SHP', 'Ganderbal': 'GNL', 'Bandipora': 'BND',
  'Kupwara': 'KPW', 'Jammu': 'JMU', 'Samba': 'SMB',
  'Kathua': 'KTH', 'Udhampur': 'UDH', 'Reasi': 'RSI',
  'Rajouri': 'RJR', 'Poonch': 'PNC', 'Doda': 'DDA',
  'Kishtwar': 'KSW', 'Ramban': 'RMB',
};

const LIST_INCLUDE = {
  scheme: { select: { id: true, title: true, code: true } },
  project: { select: { id: true, name: true } },
} as const;

const UPDATABLE_FIELDS = [
  'fullName', 'gender', 'age', 'phone',
  'district', 'block', 'village', 'latitude', 'longitude',
  'landHolding', 'landType', 'khasraNumber',
  'fpoName', 'fpoMemberId',
  'isYouth', 'isWoman', 'isBpl', 'category',
  'applicationStatus', 'status', 'sanctionedAmount', 'remarks',
  'schemeId', 'projectId',
] as const;

@Injectable()
export class BeneficiariesService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Access rules ─────────────────────────────────────────────────────────
  /** District/field users may only record beneficiaries in their own district; PIU users in their agency. */
  private applyOwnScope(data: any, user?: RequestUser) {
    if (!user || isProjectWide(user)) return data;
    if (user.accessLevel === AccessLevel.PIU) return { ...data, agency: user.piu };
    return { ...data, district: user.district };
  }

  private async findInScope(id: number, user?: RequestUser) {
    const row = await this.prisma.beneficiary.findFirst({ where: { AND: [{ id }, beneficiaryScope(user)] } });
    if (!row) throw new NotFoundException('Beneficiary not found');
    return row;
  }

  // ── UHID Generation ──────────────────────────────────────────────────────
  // Continues from the highest existing number for the prefix (counting rows
  // could reuse a number after deletions).
  private async generateUHID(district?: string): Promise<string> {
    const year = new Date().getFullYear();
    const distCode = (district && DISTRICT_CODES[district]) ? DISTRICT_CODES[district] : 'UNK';
    const prefix = `JKCIP-${year}-${distCode}-`;
    const last = await this.prisma.beneficiary.findFirst({
      where: { uhid: { startsWith: prefix } },
      orderBy: { uhid: 'desc' },
      select: { uhid: true },
    });
    const next = last?.uhid ? parseInt(last.uhid.slice(prefix.length), 10) + 1 : 1;
    return `${prefix}${String(next).padStart(6, '0')}`;
  }

  // ── Reference Number Generation ──────────────────────────────────────────
  private generateReferenceNumber(): string {
    const year = new Date().getFullYear();
    const random = Math.floor(100000 + Math.random() * 900000);
    return `BEN-${year}-${random}`;
  }

  // ── Duplicate Detection ──────────────────────────────────────────────────
  async checkDuplicates(data: {
    fullName?: string;
    aadhaarNumber?: string;
    district?: string;
    village?: string;
    phone?: string;
    excludeId?: number;
  }): Promise<{ isDuplicate: boolean; matches: any[] }> {
    const matches: any[] = [];
    const notSelf = data.excludeId ? { id: { not: data.excludeId } } : {};
    const select = { id: true, fullName: true, uhid: true, district: true, village: true };

    // 1. Aadhaar (definite duplicate) — matched on the keyed hash, never the number itself
    const aadhaar = normalizeAadhaar(data.aadhaarNumber);
    if (aadhaar) {
      const byAadhaar = await this.prisma.beneficiary.findFirst({ where: { aadhaarHash: hashAadhaar(aadhaar), ...notSelf }, select });
      if (byAadhaar) matches.push({ ...byAadhaar, matchType: 'AADHAAR', confidence: 'HIGH' });
    }

    // 2. Name + village + district (likely duplicate)
    if (data.fullName && data.district && data.village) {
      const byLocation = await this.prisma.beneficiary.findFirst({
        where: {
          fullName: { equals: data.fullName, mode: 'insensitive' },
          district: data.district,
          village: { equals: data.village, mode: 'insensitive' },
          ...notSelf,
        },
        select,
      });
      if (byLocation && !matches.find(m => m.id === byLocation.id)) {
        matches.push({ ...byLocation, matchType: 'NAME_LOCATION', confidence: 'MEDIUM' });
      }
    }

    // 3. Phone (possible duplicate)
    if (data.phone) {
      const byPhone = await this.prisma.beneficiary.findFirst({ where: { phone: data.phone, ...notSelf }, select });
      if (byPhone && !matches.find(m => m.id === byPhone.id)) {
        matches.push({ ...byPhone, matchType: 'PHONE', confidence: 'LOW' });
      }
    }

    return { isDuplicate: matches.length > 0, matches };
  }

  private async assertAadhaarUnique(raw: string | undefined, excludeId?: number) {
    const aadhaar = normalizeAadhaar(raw);
    if (!aadhaar) return;
    const existing = await this.prisma.beneficiary.findFirst({
      where: { aadhaarHash: hashAadhaar(aadhaar), ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { uhid: true, referenceNumber: true, fullName: true },
    });
    if (existing) {
      throw new ConflictException(
        `Duplicate Aadhaar detected. Beneficiary already registered as ${existing.uhid ?? existing.referenceNumber} — ${existing.fullName}`,
      );
    }
  }

  // ── Create ───────────────────────────────────────────────────────────────
  async create(dto: any, user?: RequestUser) {
    dto = this.applyOwnScope(dto, user);
    await this.assertAadhaarUnique(dto.aadhaarNumber);
    const uhid = dto.uhid || await this.generateUHID(dto.district);
    const referenceNumber = dto.referenceNumber || this.generateReferenceNumber();

    const created = await this.prisma.beneficiary.create({
      data: {
        fullName: dto.fullName,
        uhid,
        referenceNumber,
        ...aadhaarColumns(dto.aadhaarNumber),
        gender: dto.gender || null,
        age: dto.age || null,
        phone: dto.phone || null,
        district: dto.district || null,
        block: dto.block || null,
        village: dto.village || null,
        latitude: dto.latitude || null,
        longitude: dto.longitude || null,
        landHolding: dto.landHolding || null,
        landType: dto.landType || null,
        khasraNumber: dto.khasraNumber || null,
        fpoName: dto.fpoName || null,
        fpoMemberId: dto.fpoMemberId || null,
        isYouth: dto.isYouth || false,
        isWoman: dto.isWoman || false,
        isBpl: dto.isBpl || false,
        category: dto.category || 'GENERAL',
        applicationStatus: dto.applicationStatus || 'PENDING',
        status: dto.status || 'IDENTIFIED',
        sanctionedAmount: dto.sanctionedAmount || 0,
        remarks: dto.remarks || null,
        agency: dto.agency || null,
        schemeId: dto.schemeId || null,
        projectId: dto.projectId || null,
        createdById: user?.userId || null,
      },
      include: LIST_INCLUDE,
    });
    return stripAadhaar(created);
  }

  // ── Update ───────────────────────────────────────────────────────────────
  async update(id: number, dto: any, user?: RequestUser) {
    await this.findInScope(id, user);
    dto = this.applyOwnScope(dto, user);

    const updateData: any = {};
    UPDATABLE_FIELDS.forEach(f => { if (dto[f] !== undefined) updateData[f] = dto[f]; });
    if (!isProjectWide(user)) {
      // Keep the record inside the user's own district / agency.
      if (user!.accessLevel === AccessLevel.PIU) updateData.agency = user!.piu;
      else updateData.district = user!.district;
    }
    // Aadhaar only changes when a new number is typed; a masked value or blank leaves it as is.
    if (dto.aadhaarNumber && /^\d[\d\s-]*$/.test(String(dto.aadhaarNumber))) {
      await this.assertAadhaarUnique(dto.aadhaarNumber, id);
      Object.assign(updateData, aadhaarColumns(dto.aadhaarNumber));
    }

    const updated = await this.prisma.beneficiary.update({ where: { id }, data: updateData, include: LIST_INCLUDE });
    return stripAadhaar(updated);
  }

  // ── Find All (paged) ─────────────────────────────────────────────────────
  // The register holds tens of thousands of portal applications, so this
  // always returns one page plus the total matching count.
  async findAll(filters: {
    district?: string;
    block?: string;
    status?: string;
    category?: string;
    applicationStatus?: string;
    schemeId?: number;
    componentId?: number;
    subComponentId?: number;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}, user?: RequestUser) {
    const where: Prisma.BeneficiaryWhereInput = {};
    if (filters.district) where.district = filters.district;
    if (filters.block) where.block = filters.block;
    if (filters.status) where.status = filters.status as BeneficiaryStatus;
    if (filters.category) where.category = filters.category as BeneficiaryCategory;
    if (filters.applicationStatus) where.applicationStatus = filters.applicationStatus as ApplicationStatus;
    if (filters.schemeId) where.schemeId = filters.schemeId;
    // Component/sub-component filter narrower than a specific scheme ("activity"); all three
    // can combine since they constrain the same scheme relation from different directions.
    if (filters.subComponentId) where.scheme = { subComponentId: filters.subComponentId };
    else if (filters.componentId) where.scheme = { subComponent: { componentId: filters.componentId } };
    if (filters.search) {
      where.OR = [
        { fullName: { contains: filters.search, mode: 'insensitive' } },
        { uhid: { contains: filters.search, mode: 'insensitive' } },
        { referenceNumber: { contains: filters.search, mode: 'insensitive' } },
        { phone: { contains: filters.search } },
      ];
    }
    const scoped = { AND: [where, beneficiaryScope(user)] };
    const pageSize = Math.min(Math.max(filters.pageSize || 50, 1), 500);
    const page = Math.max(filters.page || 1, 1);

    const [items, total] = await Promise.all([
      this.prisma.beneficiary.findMany({
        where: scoped,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: LIST_INCLUDE,
      }),
      this.prisma.beneficiary.count({ where: scoped }),
    ]);
    return { items: items.map(stripAadhaar), total, page, pageSize };
  }

  // ── Stats: counts computed in the database ───────────────────────────────
  // Used by the Beneficiaries, Map and Reports pages instead of downloading
  // every record and counting in the browser. Limited to the user's scope.
  async getStats(user?: RequestUser) {
    const counts = Prisma.raw(`
      count(*)::int AS total,
      count(*) FILTER (WHERE "applicationStatus" = 'APPROVED')::int AS approved,
      count(*) FILTER (WHERE "applicationStatus" = 'PENDING')::int AS pending,
      count(*) FILTER (WHERE "applicationStatus" = 'REVERTED')::int AS reverted,
      count(*) FILTER (WHERE "applicationStatus" = 'REJECTED')::int AS rejected,
      count(*) FILTER (WHERE "isWoman")::int AS women,
      count(*) FILTER (WHERE lower(gender) = 'male')::int AS men,
      count(*) FILTER (WHERE "isYouth")::int AS youth,
      count(*) FILTER (WHERE "isBpl")::int AS bpl,
      count(*) FILTER (WHERE status = 'SUPPORTED')::int AS supported,
      count(*) FILTER (WHERE category = 'SC')::int AS sc,
      count(*) FILTER (WHERE category = 'ST')::int AS st,
      count(*) FILTER (WHERE category = 'OBC')::int AS obc,
      count(*) FILTER (WHERE category = 'PHH')::int AS phh,
      count(*) FILTER (WHERE category = 'GENERAL')::int AS general,
      count(*) FILTER (WHERE latitude IS NOT NULL)::int AS "withGps",
      coalesce(sum("sanctionedAmount"), 0)::float AS "sanctionedAmount"`);
    const scope = beneficiaryScopeSql(user);
    const [totals, byDistrict, byCategory, byScheme, byAgency] = await Promise.all([
      this.prisma.$queryRaw<any[]>`SELECT ${counts} FROM "Beneficiary" WHERE ${scope}`,
      this.prisma.$queryRaw<any[]>`SELECT coalesce(district, 'Unknown') AS district, ${counts} FROM "Beneficiary" WHERE ${scope} GROUP BY 1 ORDER BY total DESC`,
      this.prisma.$queryRaw<any[]>`SELECT category::text AS category, ${counts} FROM "Beneficiary" WHERE ${scope} GROUP BY 1 ORDER BY total DESC`,
      this.prisma.$queryRaw<any[]>`SELECT "schemeId", ${counts} FROM "Beneficiary" WHERE ${scope} GROUP BY 1 ORDER BY total DESC`,
      this.prisma.$queryRaw<any[]>`SELECT coalesce(agency, 'Not recorded') AS agency, ${counts} FROM "Beneficiary" WHERE ${scope} GROUP BY 1 ORDER BY total DESC`,
    ]);
    return { totals: totals[0], byDistrict, byCategory, byScheme, byAgency };
  }

  // ── Export: the full register as compact rows (for Excel downloads) ──────
  async exportRegister(user?: RequestUser) {
    const columns = [
      'referenceNumber', 'uhid', 'fullName', 'gender', 'age', 'category', 'applicationStatus', 'status',
      'district', 'block', 'village', 'isWoman', 'isYouth', 'isBpl', 'phone',
      'sanctionedAmount', 'scheme', 'agency', 'createdAt',
    ];
    const rows = await this.prisma.beneficiary.findMany({
      where: beneficiaryScope(user),
      orderBy: [{ district: 'asc' }, { id: 'asc' }],
      select: {
        referenceNumber: true, uhid: true, fullName: true, gender: true, age: true, category: true,
        applicationStatus: true, status: true, district: true, block: true, village: true,
        isWoman: true, isYouth: true, isBpl: true, phone: true, sanctionedAmount: true,
        scheme: { select: { title: true } }, agency: true, createdAt: true,
      },
    });
    return {
      columns,
      rows: rows.map((r) => [
        r.referenceNumber, r.uhid, r.fullName, r.gender, r.age, r.category, r.applicationStatus, r.status,
        r.district, r.block, r.village, r.isWoman, r.isYouth, r.isBpl, r.phone,
        r.sanctionedAmount, r.scheme?.title ?? null, r.agency, r.createdAt,
      ]),
    };
  }

  // ── Update Status ────────────────────────────────────────────────────────
  async updateStatus(id: number, status: string, user?: RequestUser) {
    await this.findInScope(id, user);
    const updated = await this.prisma.beneficiary.update({
      where: { id },
      data: { status: status as BeneficiaryStatus },
    });
    return stripAadhaar(updated);
  }

  // ── Bulk Import ──────────────────────────────────────────────────────────
  async bulkImport(rows: any[], user?: RequestUser): Promise<{
    imported: number;
    skipped: number;
    errors: { row: number; reason: string; data: any }[];
  }> {
    const errors: { row: number; reason: string; data: any }[] = [];
    const batchId = `BATCH-${Date.now()}`;
    let imported = 0;
    let skipped = 0;
    // Never echo Aadhaar numbers back in error reports.
    const safe = (row: any) => ({ ...row, aadhaarNumber: row?.aadhaarNumber ? '***' : undefined });

    for (let i = 0; i < rows.length; i++) {
      const row = this.applyOwnScope({ ...rows[i], district: rows[i]?.district?.trim() }, user);
      const rowNum = i + 2; // 1-indexed + header row

      try {
        if (!row.fullName?.trim()) {
          errors.push({ row: rowNum, reason: 'fullName is required', data: safe(row) });
          skipped++;
          continue;
        }

        const aadhaar = normalizeAadhaar(row.aadhaarNumber);
        if (aadhaar) {
          const existing = await this.prisma.beneficiary.findFirst({
            where: { aadhaarHash: hashAadhaar(aadhaar) },
            select: { uhid: true, referenceNumber: true },
          });
          if (existing) {
            errors.push({ row: rowNum, reason: `Duplicate Aadhaar — already registered as ${existing.uhid ?? existing.referenceNumber}`, data: safe(row) });
            skipped++;
            continue;
          }
        }

        let schemeId: number | null = null;
        if (row.schemeCode) {
          const scheme = await this.prisma.scheme.findFirst({
            where: { code: { equals: row.schemeCode.trim(), mode: 'insensitive' } },
          });
          if (scheme) schemeId = scheme.id;
        }

        await this.prisma.beneficiary.create({
          data: {
            fullName: row.fullName.trim(),
            uhid: await this.generateUHID(row.district),
            referenceNumber: this.generateReferenceNumber(),
            ...aadhaarColumns(aadhaar),
            gender: row.gender?.trim() || null,
            age: row.age ? parseInt(row.age) : null,
            phone: row.phone?.trim() || null,
            district: row.district || null,
            block: row.block?.trim() || null,
            village: row.village?.trim() || null,
            latitude: row.latitude ? parseFloat(row.latitude) : null,
            longitude: row.longitude ? parseFloat(row.longitude) : null,
            landHolding: row.landHolding ? parseFloat(row.landHolding) : null,
            landType: row.landType?.trim() || null,
            khasraNumber: row.khasraNumber?.trim() || null,
            fpoName: row.fpoName?.trim() || null,
            fpoMemberId: row.fpoMemberId?.trim() || null,
            isYouth: ['yes','y','true','1'].includes(String(row.isYouth || '').toLowerCase()),
            isWoman: ['yes','y','true','1'].includes(String(row.isWoman || '').toLowerCase()),
            isBpl: ['yes','y','true','1'].includes(String(row.isBpl || '').toLowerCase()),
            category: (['SC','ST','OBC','PHH','GENERAL'].includes(row.category?.toUpperCase())
              ? row.category.toUpperCase() : 'GENERAL') as BeneficiaryCategory,
            applicationStatus: (['PENDING','APPROVED','REVERTED','REJECTED'].includes(row.applicationStatus?.toUpperCase())
              ? row.applicationStatus.toUpperCase() : 'PENDING') as ApplicationStatus,
            status: 'IDENTIFIED' as BeneficiaryStatus,
            agency: row.agency || null,
            importBatchId: batchId,
            schemeId,
            createdById: user?.userId || null,
          },
        });
        imported++;
      } catch (err: any) {
        errors.push({ row: rowNum, reason: err.message || 'Unknown error', data: safe(row) });
        skipped++;
      }
    }

    return { imported, skipped, errors };
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  async getSummary(user?: RequestUser) {
    const where = beneficiaryScope(user);
    const [total, byStatus, byCategory, byDistrict] = await Promise.all([
      this.prisma.beneficiary.count({ where }),
      this.prisma.beneficiary.groupBy({ by: ['applicationStatus'], where, _count: { applicationStatus: true } }),
      this.prisma.beneficiary.groupBy({ by: ['category'], where, _count: { category: true } }),
      this.prisma.beneficiary.groupBy({
        by: ['district'], where, _count: { district: true },
        orderBy: { _count: { district: 'desc' } }, take: 10,
      }),
    ]);

    return {
      total,
      byStatus: byStatus.map(s => ({ status: s.applicationStatus, count: s._count.applicationStatus })),
      byCategory: byCategory.map(c => ({ category: c.category, count: c._count.category })),
      byDistrict: byDistrict.map(d => ({ district: d.district, count: d._count.district })),
    };
  }
}
