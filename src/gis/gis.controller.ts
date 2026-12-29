import { BadRequestException, Controller, Get, NotFoundException, Param, ParseIntPipe, Query, Req } from '@nestjs/common';
import { GisFilters, GisService } from './gis.service';

const num = (v?: string) => (v === undefined || v === '' ? undefined : Number(v));

function filters(q: Record<string, string>): GisFilters {
  return {
    district: q.district || undefined,
    block: q.block || undefined,
    village: q.village || undefined,
    schemeId: num(q.schemeId),
    status: q.status || undefined,
    agency: q.agency || undefined,
  };
}

/** Map and spatial queries. Every result is limited to the user's access scope. */
@Controller('gis')
export class GisController {
  constructor(private readonly gis: GisService) {}

  @Get('points')
  points(@Req() req: any, @Query() q: Record<string, string>) {
    return this.gis.points(req.user, filters(q), {
      zoom: num(q.zoom) ?? 8,
      south: num(q.south), west: num(q.west), north: num(q.north), east: num(q.east),
    });
  }

  @Get('points/:id')
  async point(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    const row = await this.gis.point(req.user, id);
    if (!row) throw new NotFoundException('Application not found');
    return row;
  }

  @Get('districts')
  districts(@Req() req: any, @Query() q: Record<string, string>) {
    return this.gis.districts(req.user, filters(q));
  }

  @Get('blocks')
  blocks(@Req() req: any, @Query() q: Record<string, string>) {
    return this.gis.blocks(req.user, filters(q));
  }

  @Get('villages')
  villages(@Req() req: any, @Query() q: Record<string, string>) {
    if (!q.block && !q.district) throw new BadRequestException('Choose a district or block first');
    return this.gis.villages(req.user, filters(q));
  }

  @Get('near')
  near(@Req() req: any, @Query() q: Record<string, string>) {
    const lat = num(q.lat), lng = num(q.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new BadRequestException('lat and lng are required');
    return this.gis.near(req.user, filters(q), lat!, lng!, num(q.radius) ?? 1000);
  }

  @Get('duplicates/summary')
  duplicateSummary(@Req() req: any, @Query() q: Record<string, string>) {
    return this.gis.duplicateSummary(req.user, filters(q), num(q.radius));
  }

  @Get('duplicates')
  duplicates(@Req() req: any, @Query() q: Record<string, string>) {
    const kind = q.kind || 'same-scheme';
    if (!['same-scheme', 'multi-scheme', 'same-site'].includes(kind)) throw new BadRequestException('Unknown check');
    return this.gis.duplicates(req.user, filters(q), kind, {
      radius: num(q.radius), page: num(q.page), pageSize: num(q.pageSize), meetingPoints: q.meetingPoints === 'true',
    });
  }

  @Get('gps-quality')
  gpsQuality(@Req() req: any, @Query() q: Record<string, string>) {
    return this.gis.gpsQuality(req.user, filters(q));
  }

  @Get('gps-quality/far')
  far(@Req() req: any, @Query() q: Record<string, string>) {
    return this.gis.farFromBlock(req.user, filters(q), num(q.page) ?? 1, Math.min(num(q.pageSize) ?? 50, 200));
  }
}
