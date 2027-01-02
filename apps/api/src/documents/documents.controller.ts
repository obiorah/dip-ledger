import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { documentInput, documentListQuery } from '@dip-ledger/contracts';
import { RequireEntitlement, RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { DocumentsService } from './documents.service.js';

/** A photo is of a shift, a dip, an expense, a lodgement or a write-off: either feature has some. */
const DOCUMENT_FEATURES = ['forecourt.shifts', 'mart.pos'] as const;

/**
 * NFR-22, SHF-01, SHF-13: photos of shift records. Whoever may open a shift passes the route's check; the
 * service then checks the record itself: its station, and for a terminal's summary a manager there
 * (`shift.close` for others), as SHF-13 says.
 */
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Post('uploads')
  @HttpCode(200)
  @RequirePermission('shift.open')
  @RequireEntitlement(DOCUMENT_FEATURES)
  upload(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.documents.upload(auth, parse(documentInput, body));
  }

  @Post('stored')
  @HttpCode(204)
  @RequirePermission('shift.open')
  @RequireEntitlement(DOCUMENT_FEATURES)
  stored(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<void> {
    return this.documents.stored(auth, parse(documentInput, body));
  }

  @Get()
  @RequirePermission('reports.station.view')
  @RequireEntitlement(DOCUMENT_FEATURES)
  list(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.documents.list(auth, parse(documentListQuery, query));
  }
}
