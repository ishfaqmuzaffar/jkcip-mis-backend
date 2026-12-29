import { ConflictException, Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { PrismaService } from '../prisma.service';
import { AuditService } from '../audit/audit.service';
import type { RequestUser } from '../common/access-scope';

// Shared with the command-line import so both apply the same mapping rules.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mapping = require('../../prisma/portal-mapping');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { assignUhids } = require('../../prisma/assign-uhids');

const JOB_NAME = 'portal-sync';
const TIMEZONE = 'Asia/Kolkata';
const PAGE_SIZE = 1000;

/**
 * Nightly pull of every application from the JKCIP portal report API into
 * the beneficiary register.
 *
 * The portal serves rows in a random order on every request, so one walk
 * through its pages sees only about two-thirds of the applications. A run
 * makes up to PORTAL_SYNC_MAX_PASSES walks and stops as soon as every
 * application has been received. Each page is written as soon as it
 * arrives (new rows created, changed rows updated, unchanged rows skipped
 * by fingerprint), so memory stays at one page and an interrupted run keeps
 * what it already wrote. Applications missed in one night are picked up
 * the next.
 */
@Injectable()
export class PortalSyncService implements OnModuleInit {
  private readonly logger = new Logger('PortalSync');
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  private get baseUrl() {
    return this.config.get('JKCIP_PORTAL_BASE_URL') || 'https://jkcip.jk.gov.in/jkcip-report';
  }
  private get credentialsSet() {
    return !!(this.config.get('JKCIP_PORTAL_USERNAME') && this.config.get('JKCIP_PORTAL_PASSWORD'));
  }
  private get enabled() {
    return String(this.config.get('PORTAL_SYNC_ENABLED') ?? 'true').toLowerCase() !== 'false';
  }
  private get cron() {
    return this.config.get('PORTAL_SYNC_CRON') || '30 1 * * *';
  }
  private get maxPasses() {
    return Math.max(1, Number(this.config.get('PORTAL_SYNC_MAX_PASSES')) || 4);
  }

  async onModuleInit() {
    // A run still marked RUNNING was cut off by a restart.
    await this.prisma.portalSyncRun.updateMany({
      where: { status: 'RUNNING' },
      data: { status: 'FAILED', finishedAt: new Date(), message: 'Interrupted: the server stopped during the run' },
    });
    if (!this.enabled) return this.logger.log('Nightly portal sync is switched off (PORTAL_SYNC_ENABLED=false)');
    if (!this.credentialsSet) return this.logger.warn('Nightly portal sync not scheduled: JKCIP_PORTAL_USERNAME / PASSWORD are not set');
    const job = new CronJob(this.cron, () => void this.start('SCHEDULED').catch((e) => this.logger.error(e.message)), null, false, TIMEZONE);
    this.scheduler.addCronJob(JOB_NAME, job as any);
    job.start();
    this.logger.log(`Nightly portal sync scheduled (${this.cron}, ${TIMEZONE}); next run ${job.nextDate().toISO()}`);
  }

  /** Current configuration and the latest run, for the Data Sync page. */
  async status() {
    let nextRunAt: string | null = null;
    try {
      nextRunAt = this.scheduler.getCronJob(JOB_NAME).nextDate().toISO();
    } catch {
      /* not scheduled */
    }
    const last = await this.prisma.portalSyncRun.findFirst({ orderBy: { id: 'desc' } });
    const lastSuccess = await this.prisma.portalSyncRun.findFirst({
      where: { status: { in: ['SUCCESS', 'PARTIAL'] } },
      orderBy: { id: 'desc' },
    });
    const portalRows = await this.prisma.beneficiary.count({ where: { importBatchId: mapping.BATCH_ID } });
    return {
      enabled: this.enabled,
      credentialsSet: this.credentialsSet,
      schedule: this.cron,
      timezone: TIMEZONE,
      maxPasses: this.maxPasses,
      nextRunAt,
      running: this.running,
      portalRows,
      last,
      lastSuccessAt: lastSuccess?.finishedAt ?? null,
    };
  }

  runs(limit = 30) {
    return this.prisma.portalSyncRun.findMany({ orderBy: { id: 'desc' }, take: Math.min(Math.max(limit, 1), 200) });
  }

  /** Starts a run in the background and returns its record straight away. */
  async start(trigger: 'SCHEDULED' | 'MANUAL', user?: RequestUser) {
    if (!this.credentialsSet) throw new ServiceUnavailableException('Portal credentials are not configured on the server');
    if (this.running) throw new ConflictException('A portal sync is already running');
    this.running = true;
    const run = await this.prisma.portalSyncRun.create({
      data: { trigger, triggeredBy: user?.email ?? null },
    });
    this.logger.log(`Run #${run.id} started (${trigger}${user ? ` by ${user.email}` : ''})`);
    void this.execute(run.id, user).finally(() => (this.running = false));
    return run;
  }

  private async execute(runId: number, user?: RequestUser) {
    const seen = new Set<number>();
    const totals = { created: 0, updated: 0, unchanged: 0 };
    let portalTotal: number | null = null;
    let passes = 0;
    const progress = (extra: Record<string, any> = {}) =>
      this.prisma.portalSyncRun.update({
        where: { id: runId },
        data: { passes, portalTotal, seen: seen.size, ...totals, ...extra },
      });
    try {
      const schemeFor = await mapping.makeSchemeResolver(this.prisma);
      while (passes < this.maxPasses) {
        passes++;
        let rowsThisPass = 0;
        for (let n = 0; ; n++) {
          const rows = await this.fetchPage(n);
          rowsThisPass += rows.length;
          // Each application is written once per run, however often it is served.
          const fresh: any[] = [];
          for (const r of rows) {
            if (r && r.id != null && !seen.has(r.id)) {
              seen.add(r.id);
              fresh.push(r);
            }
          }
          if (fresh.length) {
            const counts = await mapping.upsertPortalRows(this.prisma, fresh.map((r) => mapping.mapPortalRecord(r, schemeFor)));
            totals.created += counts.created;
            totals.updated += counts.updated;
            totals.unchanged += counts.unchanged;
          }
          await progress();
          if (rows.length < PAGE_SIZE) break;
        }
        portalTotal = rowsThisPass;
        this.logger.log(`Run #${runId} pass ${passes}: portal ${portalTotal}, received ${seen.size}`);
        if (seen.size >= portalTotal) break;
      }
      const uhidsAssigned = Number(await assignUhids(this.prisma)) || 0;
      await mapping.refreshSchemeAchieved(this.prisma);
      const complete = portalTotal !== null && seen.size >= portalTotal;
      const message = complete
        ? `All ${seen.size.toLocaleString('en-IN')} portal applications received`
        : `${seen.size.toLocaleString('en-IN')} of ${(portalTotal ?? 0).toLocaleString('en-IN')} applications received in ${passes} passes; the rest will come in the next run`;
      await progress({ status: complete ? 'SUCCESS' : 'PARTIAL', finishedAt: new Date(), uhidsAssigned, message });
      this.logger.log(`Run #${runId} finished: ${message}; ${totals.created} new, ${totals.updated} updated`);
      await this.audit.log({
        userId: user?.userId ?? null,
        userEmail: user?.email ?? 'system (nightly sync)',
        action: 'SYNC',
        entity: 'portal-sync',
        entityId: String(runId),
        details: { status: complete ? 'SUCCESS' : 'PARTIAL', portalTotal, seen: seen.size, ...totals, uhidsAssigned },
      });
    } catch (err) {
      const message = `Failed: ${err?.message ?? err}`;
      this.logger.error(`Run #${runId} ${message}`);
      await progress({ status: 'FAILED', finishedAt: new Date(), message }).catch(() => undefined);
      await this.audit.log({
        userId: user?.userId ?? null,
        userEmail: user?.email ?? 'system (nightly sync)',
        action: 'SYNC',
        entity: 'portal-sync',
        entityId: String(runId),
        details: { status: 'FAILED', message, seen: seen.size, ...totals },
      });
    }
  }

  /** A fresh token per request: the next login with the same account invalidates the last one. */
  private async token(): Promise<string> {
    const res = await fetch(`${this.baseUrl}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: this.config.get('JKCIP_PORTAL_USERNAME'),
        password: this.config.get('JKCIP_PORTAL_PASSWORD'),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`portal sign-in failed (HTTP ${res.status})`);
    const body: any = await res.json();
    if (!body?.token) throw new Error('portal sign-in returned no token');
    return body.token;
  }

  private async fetchPage(n: number): Promise<any[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`${this.baseUrl}/jkcip/jkcip-report?page=${n}&size=${PAGE_SIZE}`, {
          method: 'POST', // the portal requires POST for this read
          headers: { Authorization: `Bearer ${await this.token()}` },
          signal: AbortSignal.timeout(120_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        if (!Array.isArray(body)) throw new Error('response was not a list');
        // Keep only the fields the mapping uses; the portal sends 300+.
        return body.map(mapping.slimRecord);
      } catch (err) {
        if (attempt >= 4) throw new Error(`portal page ${n}: ${err.message}`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
  }
}
