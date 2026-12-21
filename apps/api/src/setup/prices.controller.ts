import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  priceHistoryQuery,
  pricesQuery,
  returnToCompanyPriceInput,
  setPriceInput,
} from '@dip-ledger/contracts';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type ApiResponse, type TenantAuth } from '../common/http.js';
import { historyCsv, PricesService } from './prices.service.js';

/**
 * SET-10 to SET-13. The plan feature depends on the product (fuel or mart), so the service checks it.
 */
@Controller('prices')
export class PricesController {
  constructor(private readonly prices: PricesService) {}

  @Get()
  @RequirePermission('station.setup')
  current(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.prices.current(auth, parse(pricesQuery, query));
  }

  @Post()
  @RequirePermission('price.set')
  set(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.prices.set(auth, parse(setPriceInput, body));
  }

  @Post(':id/cancel')
  @HttpCode(204)
  // Everyone with price.set holds price.station.end too; the service checks the price's own scope.
  @RequirePermission('price.station.end')
  cancel(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.prices.cancel(auth, id);
  }

  @Post('return-to-company')
  @HttpCode(200)
  @RequirePermission('price.station.end')
  returnToCompanyPrice(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.prices.returnToCompanyPrice(auth, parse(returnToCompanyPriceInput, body));
  }

  @Get('history')
  @RequirePermission('station.setup')
  async history(
    @TenantCaller() auth: TenantAuth,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ApiResponse,
  ) {
    const input = parse(priceHistoryQuery, query);
    const history = await this.prices.history(auth, input);
    if (input.format !== 'csv') return history;
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="price-history.csv"');
    return historyCsv(history.changes);
  }
}
