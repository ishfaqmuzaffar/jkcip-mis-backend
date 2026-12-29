import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { beneficiaryScopeSql, RequestUser } from '../common/access-scope';

/**
 * GIS queries over the beneficiary register: clustered points, block and
 * village views, radius search, duplicate-investment checks and GPS quality.
 *
 * GPS quality rules (applied everywhere a location is used):
 *  - placeholder: both coordinates are whole or one-decimal numbers
 *    (e.g. 33.0, 75.0) — typed in, not captured.
 *  - crowded spot: HOTSPOT_MIN or more applications at the same point
 *    (~11 m) — usually recorded at an office, not at the field. Shown on
 *    the map, but left out of block/village centres and same-site checks.
 *  - far from block: more than FAR_KM from the median location of its
 *    block's other applications.
 */
export interface GisFilters {
  district?: string;
  block?: string;
  village?: string;
  schemeId?: number;
  status?: string; // applicationStatus
  agency?: string;
}

const HOTSPOT_MIN = 10;
const FAR_KM = 30;
const DEFAULT_SITE_RADIUS = 10;
/** A same-site group bigger than this is more likely a meeting point than one asset. */
const MEETING_POINT_MIN = 6;
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'REVERTED'];

// Great-circle distance in metres between (lat1,lng1) and (lat2,lng2).
const haversine = (a: string, b: string) =>
  Prisma.raw(`(2 * 6371000 * asin(sqrt(power(sin(radians(${b}.latitude - ${a}.latitude) / 2), 2) +
    cos(radians(${a}.latitude)) * cos(radians(${b}.latitude)) * power(sin(radians(${b}.longitude - ${a}.longitude) / 2), 2))))`);

const PLACEHOLDER = Prisma.raw(`(latitude * 10 = round(latitude * 10) AND longitude * 10 = round(longitude * 10))`);

@Injectable()
export class GisService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Shared WHERE: access scope + filters ─────────────────────────────────
  private where(user: RequestUser, f: GisFilters, alias = ''): Prisma.Sql {
    const c = (col: string) => Prisma.raw(alias ? `${alias}."${col}"` : `"${col}"`);
    const parts: Prisma.Sql[] = [beneficiaryScopeSql(user, alias || undefined)];
    if (f.district) parts.push(Prisma.sql`${c('district')} = ${f.district}`);
    if (f.block) parts.push(Prisma.sql`${c('block')} = ${f.block}`);
    if (f.village) parts.push(Prisma.sql`${c('village')} = ${f.village}`);
    if (f.schemeId) parts.push(Prisma.sql`${c('schemeId')} = ${f.schemeId}`);
    if (f.agency) parts.push(Prisma.sql`${c('agency')} = ${f.agency}`);
    if (f.status && STATUSES.includes(f.status)) {
      parts.push(Prisma.sql`${c('applicationStatus')}::text = ${f.status}`);
    }
    return Prisma.join(parts, ' AND ');
  }

  /** Points usable for locating things: has GPS, not a placeholder. */
  private located = Prisma.sql`latitude IS NOT NULL AND longitude IS NOT NULL AND NOT ${PLACEHOLDER}`;

  // ── Map: clusters when zoomed out, single points when zoomed in ───────────
  async points(user: RequestUser, f: GisFilters, q: { zoom: number; south?: number; west?: number; north?: number; east?: number }) {
    const zoom = Math.max(3, Math.min(19, Math.round(q.zoom || 8)));
    const bbox =
      [q.south, q.west, q.north, q.east].every((v) => Number.isFinite(v))
        ? Prisma.sql`AND latitude BETWEEN ${q.south} AND ${q.north} AND longitude BETWEEN ${q.west} AND ${q.east}`
        : Prisma.empty;
    const base = Prisma.sql`FROM "Beneficiary" WHERE ${this.where(user, f)} AND ${this.located} ${bbox}`;

    if (zoom >= 13) {
      const rows = await this.prisma.$queryRaw<any[]>`
        SELECT id, latitude, longitude, "applicationStatus"::text AS status, "schemeId"
        ${base} ORDER BY id LIMIT 5001`;
      const truncated = rows.length > 5000;
      return {
        mode: 'points',
        truncated,
        points: rows.slice(0, 5000).map((r) => [r.id, r.latitude, r.longitude, r.status, r.schemeId]),
      };
    }
    // Roughly 50 px cells at this zoom.
    const cell = 360 / 2 ** zoom / 5;
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT avg(latitude) AS lat, avg(longitude) AS lng, count(*)::int AS n,
             count(*) FILTER (WHERE "applicationStatus" = 'APPROVED')::int AS approved
      ${base}
      GROUP BY floor(latitude / ${cell}), floor(longitude / ${cell})`;
    return { mode: 'clusters', clusters: rows.map((r) => [Number(r.lat), Number(r.lng), r.n, r.approved]) };
  }

  /** Minimal detail for one map point (the popup). */
  async point(user: RequestUser, id: number) {
    const [row] = await this.prisma.$queryRaw<any[]>`
      SELECT b.id, b.uhid, b."fullName", b.gender, b.age, b.district, b.block, b.village, b.agency,
             b."applicationStatus"::text AS "applicationStatus", b.status::text AS status,
             b."sanctionedAmount", b.latitude, b.longitude, b."referenceNumber", s.title AS scheme
      FROM "Beneficiary" b LEFT JOIN "Scheme" s ON s.id = b."schemeId"
      WHERE b.id = ${id} AND ${beneficiaryScopeSql(user, 'b')}`;
    return row ?? null;
  }

  // ── Area views ───────────────────────────────────────────────────────────
  /** Per-district totals with GPS coverage. */
  districts(user: RequestUser, f: GisFilters) {
    return this.areaRollup(user, { ...f, district: undefined, block: undefined, village: undefined }, 'district');
  }

  /** Blocks (optionally of one district), each placed at the median of its good GPS points. */
  blocks(user: RequestUser, f: GisFilters) {
    return this.areaRollup(user, { ...f, block: undefined, village: undefined }, 'block');
  }

  /** Villages of one block (or district), placed the same way. */
  villages(user: RequestUser, f: GisFilters) {
    return this.areaRollup(user, { ...f, village: undefined }, 'village');
  }

  private async areaRollup(user: RequestUser, f: GisFilters, level: 'district' | 'block' | 'village') {
    const key = Prisma.raw(`"${level}"`);
    const parent = level === 'district' ? Prisma.raw(`NULL::text`) : Prisma.raw(level === 'block' ? `min(district)` : `min(block)`);
    const rows = await this.prisma.$queryRaw<any[]>`
      WITH scoped AS (
        SELECT * FROM "Beneficiary" WHERE ${this.where(user, f)} AND ${key} IS NOT NULL
      ),
      spots AS (
        SELECT round(latitude::numeric, 4) AS la, round(longitude::numeric, 4) AS lo
        FROM scoped WHERE ${this.located}
        GROUP BY 1, 2 HAVING count(*) >= ${HOTSPOT_MIN}
      ),
      good AS (
        SELECT s.${key} AS area, s.latitude, s.longitude FROM scoped s
        WHERE ${this.located}
          AND NOT EXISTS (SELECT 1 FROM spots p WHERE p.la = round(s.latitude::numeric, 4) AND p.lo = round(s.longitude::numeric, 4))
      ),
      centre AS (
        SELECT area,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY latitude) AS lat,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY longitude) AS lng
        FROM good GROUP BY area
      )
      SELECT a.${key} AS name, ${parent} AS parent,
             count(*)::int AS total,
             count(*) FILTER (WHERE "applicationStatus" = 'APPROVED')::int AS approved,
             count(*) FILTER (WHERE "applicationStatus" = 'PENDING')::int AS pending,
             count(*) FILTER (WHERE "applicationStatus" = 'REJECTED')::int AS rejected,
             count(*) FILTER (WHERE "isWoman")::int AS women,
             count(*) FILTER (WHERE "isYouth")::int AS youth,
             count(*) FILTER (WHERE "isBpl")::int AS bpl,
             coalesce(sum("sanctionedAmount"), 0)::float AS released,
             count(*) FILTER (WHERE latitude IS NOT NULL AND NOT ${PLACEHOLDER})::int AS "withGps",
             min(c.lat) AS lat, min(c.lng) AS lng
      FROM scoped a LEFT JOIN centre c ON c.area = a.${key}
      GROUP BY a.${key}
      ORDER BY total DESC`;
    return rows.map((r) => ({ ...r, lat: r.lat === null ? null : Number(r.lat), lng: r.lng === null ? null : Number(r.lng) }));
  }

  // ── Spatial query: everything within a radius of a point ─────────────────
  async near(user: RequestUser, f: GisFilters, lat: number, lng: number, radiusM: number) {
    const r = Math.max(50, Math.min(50_000, radiusM || 1000));
    const dLat = r / 111_000;
    const dLng = r / (111_000 * Math.cos((lat * Math.PI) / 180));
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT b.id, b.uhid, b."fullName", b.village, b.block, b.district,
             b."applicationStatus"::text AS "applicationStatus", b."sanctionedAmount", s.title AS scheme,
             b.latitude, b.longitude,
             ${haversine('p', 'b')} AS distance
      FROM (SELECT ${lat}::float AS latitude, ${lng}::float AS longitude) p,
           "Beneficiary" b LEFT JOIN "Scheme" s ON s.id = b."schemeId"
      WHERE ${this.where(user, f, 'b')}
        AND b.latitude BETWEEN ${lat - dLat} AND ${lat + dLat}
        AND b.longitude BETWEEN ${lng - dLng} AND ${lng + dLng}
        AND NOT (b.latitude * 10 = round(b.latitude * 10) AND b.longitude * 10 = round(b.longitude * 10))
        AND ${haversine('p', 'b')} <= ${r}
      ORDER BY distance`;
    const byScheme: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const x of rows) {
      byScheme[x.scheme ?? 'No scheme'] = (byScheme[x.scheme ?? 'No scheme'] || 0) + 1;
      byStatus[x.applicationStatus] = (byStatus[x.applicationStatus] || 0) + 1;
    }
    return {
      radius: r,
      total: rows.length,
      released: rows.reduce((a, x) => a + (x.sanctionedAmount || 0), 0),
      byStatus,
      byScheme: Object.entries(byScheme).sort((a, b) => b[1] - a[1]).map(([scheme, n]) => ({ scheme, n })),
      items: rows.slice(0, 200).map((x) => ({ ...x, distance: Math.round(Number(x.distance)) })),
    };
  }

  // ── Duplicate-investment checks ──────────────────────────────────────────
  /**
   * kind:
   *  - same-scheme:  one person (Aadhaar, or phone + name) approved more
   *                  than once under the same scheme
   *  - multi-scheme: one person approved under several schemes (may be
   *                  legitimate convergence, but needs a look)
   *  - same-site:    different people approved under the same scheme within
   *                  `radius` metres of each other (same asset funded twice?)
   */
  async duplicates(user: RequestUser, f: GisFilters, kind: string, opts: { radius?: number; page?: number; pageSize?: number; meetingPoints?: boolean }) {
    const pageSize = Math.min(Math.max(opts.pageSize || 25, 1), 100);
    const page = Math.max(opts.page || 1, 1);
    const approved = { ...f, status: 'APPROVED' };

    let groups: number[][];
    let groupTotal: number;
    if (kind === 'same-site') {
      const site = await this.sameSiteGroups(user, approved, opts.radius);
      const all = opts.meetingPoints
        ? site.filter((g) => g.length >= MEETING_POINT_MIN).reverse()
        : site.filter((g) => g.length < MEETING_POINT_MIN);
      groupTotal = all.length;
      groups = all.slice((page - 1) * pageSize, page * pageSize);
    } else {
      const multi = kind === 'multi-scheme';
      const rows = await this.prisma.$queryRaw<any[]>`
        WITH p AS (
          SELECT id, "schemeId",
                 coalesce("aadhaarHash", nullif(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), '') || '|' ||
                          lower(regexp_replace("fullName", '[^A-Za-z]', '', 'g'))) AS pk
          FROM "Beneficiary"
          WHERE ${this.where(user, approved)} AND "schemeId" IS NOT NULL
        ),
        g AS (
          SELECT array_agg(id ORDER BY id) AS ids, count(*) AS n FROM p
          WHERE pk IS NOT NULL
          GROUP BY pk${multi ? Prisma.empty : Prisma.sql`, "schemeId"`}
          HAVING ${multi ? Prisma.sql`count(DISTINCT "schemeId") > 1` : Prisma.sql`count(*) > 1`}
        )
        SELECT ids, count(*) OVER ()::int AS total FROM g
        ORDER BY n DESC, ids[1]
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
      groups = rows.map((r) => r.ids.map(Number));
      groupTotal = rows[0]?.total ?? (page === 1 ? 0 : await this.countGroups(user, f, kind));
    }

    const ids = groups.flat();
    const members = ids.length
      ? await this.prisma.$queryRaw<any[]>`
          SELECT b.id, b.uhid, b."fullName", b.phone, b.village, b.block, b.district, b.agency,
                 b."sanctionedAmount", b."approvedAt", b.latitude, b.longitude, b."referenceNumber",
                 s.title AS scheme, b."schemeId"
          FROM "Beneficiary" b LEFT JOIN "Scheme" s ON s.id = b."schemeId"
          WHERE b.id IN (${Prisma.join(ids)})`
      : [];
    const byId = new Map(members.map((m) => [m.id, { ...m, phone: maskPhone(m.phone) }]));
    return {
      kind,
      total: groupTotal,
      page,
      pageSize,
      groups: groups.map((g) => {
        const items = g.map((id) => byId.get(id)).filter(Boolean);
        return {
          size: items.length,
          released: items.reduce((a, m: any) => a + (m.sanctionedAmount || 0), 0),
          items,
        };
      }),
    };
  }

  private async countGroups(user: RequestUser, f: GisFilters, kind: string): Promise<number> {
    const s = await this.duplicateSummary(user, f);
    return kind === 'multi-scheme' ? s.multiScheme : s.sameScheme;
  }

  /**
   * Different people, same scheme, approved, within `radius` metres → groups
   * (pairs joined transitively). Done in code over a grid of cells at least
   * `radius` wide, so each point is compared only with its 9 neighbouring
   * cells (~0.5 s for the whole project). Points at crowded spots are left
   * out (see gpsQuality). Results are cached briefly so paging is instant.
   */
  private siteCache = new Map<string, { at: number; groups: number[][] }>();

  private async sameSiteGroups(user: RequestUser, f: GisFilters, radiusM?: number): Promise<number[][]> {
    const r = Math.max(3, Math.min(500, radiusM || DEFAULT_SITE_RADIUS));
    const key = JSON.stringify([user?.accessLevel, user?.district, user?.piu, f, r]);
    const hit = this.siteCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.groups;

    const rows = await this.prisma.$queryRaw<{ id: number; s: number; la: number; lo: number; pk: string }[]>`
      SELECT id, "schemeId" AS s, latitude AS la, longitude AS lo,
             coalesce("aadhaarHash", nullif(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), '') || '|' ||
                      lower(regexp_replace("fullName", '[^A-Za-z]', '', 'g')), id::text) AS pk
      FROM "Beneficiary"
      WHERE ${this.where(user, f)} AND "schemeId" IS NOT NULL AND ${this.located}`;
    const spotKey = (p: { la: number; lo: number }) => `${p.la.toFixed(4)},${p.lo.toFixed(4)}`;
    const spots = new Map<string, number>();
    for (const p of rows) spots.set(spotKey(p), (spots.get(spotKey(p)) || 0) + 1);
    const good = rows.filter((p) => spots.get(spotKey(p))! < HOTSPOT_MIN);

    const cs = r / 90_000; // degrees; ≥ r in both latitude and longitude across J&K
    const cellKey = (s: number, x: number, y: number) => `${s}|${x}|${y}`;
    const grid = new Map<string, typeof good>();
    for (const p of good) {
      const k = cellKey(p.s, Math.floor(p.la / cs), Math.floor(p.lo / cs));
      let list = grid.get(k);
      if (!list) grid.set(k, (list = []));
      list.push(p);
    }
    const parent = new Map<number, number>();
    const find = (x: number): number => {
      while (parent.has(x) && parent.get(x) !== x) x = parent.get(x)!;
      return x;
    };
    for (const p of good) {
      const cx = Math.floor(p.la / cs), cy = Math.floor(p.lo / cs);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const q of grid.get(cellKey(p.s, cx + dx, cy + dy)) || []) {
            if (q.id <= p.id || q.pk === p.pk || metres(p.la, p.lo, q.la, q.lo) > r) continue;
            const ra = find(p.id), rb = find(q.id);
            if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
            if (!parent.has(Math.min(ra, rb))) parent.set(Math.min(ra, rb), Math.min(ra, rb));
          }
        }
      }
    }
    const groups = new Map<number, number[]>();
    for (const id of parent.keys()) {
      const root = find(id);
      let g = groups.get(root);
      if (!g) groups.set(root, (g = []));
      g.push(id);
    }
    const out = [...groups.values()]
      .map((g) => g.sort((x, y) => x - y))
      // Pairs and small groups first: most likely the same asset funded twice.
      .sort((x, y) => x.length - y.length || x[0] - y[0]);
    this.siteCache.set(key, { at: Date.now(), groups: out });
    return out;
  }

  /** Group counts for each check, for the summary cards. */
  async duplicateSummary(user: RequestUser, f: GisFilters, radius?: number) {
    const approved = { ...f, status: 'APPROVED' };
    const [row] = await this.prisma.$queryRaw<any[]>`
      WITH p AS (
        SELECT id, "schemeId",
               coalesce("aadhaarHash", nullif(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), '') || '|' ||
                        lower(regexp_replace("fullName", '[^A-Za-z]', '', 'g'))) AS pk
        FROM "Beneficiary" WHERE ${this.where(user, approved)} AND "schemeId" IS NOT NULL
      )
      SELECT
        (SELECT count(*) FROM (SELECT 1 FROM p WHERE pk IS NOT NULL GROUP BY pk, "schemeId" HAVING count(*) > 1) x)::int AS "sameScheme",
        (SELECT coalesce(sum(n - 1), 0) FROM (SELECT count(*) AS n FROM p WHERE pk IS NOT NULL GROUP BY pk, "schemeId" HAVING count(*) > 1) x)::int AS "sameSchemeExtra",
        (SELECT count(*) FROM (SELECT 1 FROM p WHERE pk IS NOT NULL GROUP BY pk HAVING count(DISTINCT "schemeId") > 1) x)::int AS "multiScheme"`;
    const site = await this.sameSiteGroups(user, approved, radius);
    const meeting = site.filter((g) => g.length >= MEETING_POINT_MIN).length;
    return {
      ...row,
      sameSite: site.length - meeting,
      sameSiteMeetingPoints: meeting,
      radius: Math.max(3, Math.min(500, radius || DEFAULT_SITE_RADIUS)),
      meetingPointMin: MEETING_POINT_MIN,
    };
  }

  // ── GPS quality ──────────────────────────────────────────────────────────
  async gpsQuality(user: RequestUser, f: GisFilters) {
    const [totals] = await this.prisma.$queryRaw<any[]>`
      WITH scoped AS (SELECT * FROM "Beneficiary" WHERE ${this.where(user, f)}),
      spots AS (
        SELECT round(latitude::numeric, 4) AS la, round(longitude::numeric, 4) AS lo, count(*) AS n
        FROM scoped WHERE ${this.located} GROUP BY 1, 2 HAVING count(*) >= ${HOTSPOT_MIN}
      )
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL)::int AS "noGps",
             count(*) FILTER (WHERE latitude IS NOT NULL AND ${PLACEHOLDER})::int AS placeholder,
             (SELECT coalesce(sum(n), 0) FROM spots)::int AS crowded,
             (SELECT count(*) FROM spots)::int AS "crowdedSpots"
      FROM scoped`;
    const far = await this.farFromBlock(user, f, 1, 0);
    const spots = await this.prisma.$queryRaw<any[]>`
      WITH scoped AS (SELECT * FROM "Beneficiary" WHERE ${this.where(user, f)} AND ${this.located})
      SELECT round(latitude::numeric, 4)::float AS lat, round(longitude::numeric, 4)::float AS lng, count(*)::int AS n,
             min(district) AS district, min(block) AS block, count(DISTINCT "schemeId")::int AS schemes
      FROM scoped GROUP BY 1, 2 HAVING count(*) >= ${HOTSPOT_MIN}
      ORDER BY n DESC LIMIT 50`;
    return { ...totals, farFromBlock: far.total, farKm: FAR_KM, hotspotMin: HOTSPOT_MIN, spots };
  }

  /** Applications located more than FAR_KM from the median of their block. */
  async farFromBlock(user: RequestUser, f: GisFilters, page = 1, pageSize = 50) {
    const rows = await this.prisma.$queryRaw<any[]>`
      WITH scoped AS (
        SELECT * FROM "Beneficiary" WHERE ${this.where(user, f)} AND block IS NOT NULL AND ${this.located}
      ),
      centre AS (
        SELECT block,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY latitude) AS latitude,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY longitude) AS longitude
        FROM scoped GROUP BY block HAVING count(*) >= 5
      ),
      d AS (
        SELECT b.id, b.uhid, b."fullName", b.district, b.block, b.village, b.latitude, b.longitude,
               c.latitude AS "blockLat", c.longitude AS "blockLng",
               ${haversine('c', 'b')} / 1000 AS km
        FROM scoped b JOIN centre c ON c.block = b.block
      )
      SELECT *, count(*) OVER ()::int AS total FROM d WHERE km > ${FAR_KM}
      ORDER BY km DESC LIMIT ${Math.max(pageSize, 1)} OFFSET ${(Math.max(page, 1) - 1) * pageSize}`;
    return {
      total: rows[0]?.total ?? 0,
      items: pageSize ? rows.map(({ total, km, ...r }) => ({ ...r, km: Math.round(Number(km) * 10) / 10 })) : [],
    };
  }
}

function metres(la1: number, lo1: number, la2: number, lo2: number) {
  const rad = Math.PI / 180;
  const h = Math.sin(((la2 - la1) * rad) / 2) ** 2 +
    Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin(((lo2 - lo1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

function maskPhone(p?: string | null) {
  if (!p) return null;
  const d = String(p).replace(/\D/g, '');
  return d.length >= 4 ? `XXXXXX${d.slice(-4)}` : 'XXXX';
}
