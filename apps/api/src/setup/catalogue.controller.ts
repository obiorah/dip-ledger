import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  catalogueQuery,
  createFuelProductInput,
  createItemInput,
  createNamedInput,
  starterCategoriesInput,
  updateFuelProductInput,
  updateItemInput,
  updateNamedInput,
} from '@dip-ledger/contracts';
import {
  RequireEntitlement,
  RequireCompanyPermission,
  RequirePermission,
  TenantCaller,
} from '../auth/decorators.js';
import { parse, type ApiRequest, type TenantAuth } from '../common/http.js';
import { CatalogueService } from './catalogue.service.js';

// SET-02, SET-07 to SET-09, SET-14. Whoever may look at station setup may look at the products too;
// product.catalogue.manage changes them. Nothing here is deleted: PATCH with `archived`.

/** SET-02: fuel products. */
@Controller('products')
export class FuelProductsController {
  constructor(private readonly catalogue: CatalogueService) {}

  @Get()
  @RequirePermission('station.setup')
  list(@TenantCaller() auth: TenantAuth) {
    return this.catalogue.fuelProducts(auth);
  }

  @Post()
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('forecourt.shifts')
  create(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.catalogue.createFuelProduct(auth, parse(createFuelProductInput, body));
  }

  @Patch(':id')
  @HttpCode(204)
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('forecourt.shifts')
  update(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.catalogue.updateFuelProduct(auth, id, parse(updateFuelProductInput, body));
  }
}

/** SET-07 to SET-09: mart items. */
@Controller('catalogue')
export class CatalogueController {
  constructor(private readonly catalogue: CatalogueService) {}

  @Get()
  @RequirePermission('station.setup')
  list(@TenantCaller() auth: TenantAuth, @Query() query: unknown) {
    return this.catalogue.items(auth, parse(catalogueQuery, query));
  }

  /** Categories, starter categories and custom fields. */
  @Get('options')
  @RequirePermission('station.setup')
  options(@TenantCaller() auth: TenantAuth) {
    return this.catalogue.options(auth);
  }

  @Post('categories')
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  createCategory(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.catalogue.createCategory(auth, parse(createNamedInput, body).name);
  }

  @Post('categories/starter')
  @HttpCode(200)
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  loadStarter(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.catalogue.loadStarterCategories(auth, parse(starterCategoriesInput, body).keys);
  }

  @Patch('categories/:id')
  @HttpCode(204)
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  updateCategory(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.catalogue.updateCategory(auth, id, parse(updateNamedInput, body));
  }

  @Post('custom-fields')
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  createField(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.catalogue.createCustomField(auth, parse(createNamedInput, body).name);
  }

  @Patch('custom-fields/:id')
  @HttpCode(204)
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  updateField(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.catalogue.updateCustomField(auth, id, parse(updateNamedInput, body));
  }

  @Get('import/template')
  @RequireCompanyPermission('product.catalogue.manage')
  async template(@TenantCaller() auth: TenantAuth) {
    return new StreamableFile(await this.catalogue.importTemplate(auth), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="dip-ledger-items.xlsx"',
    });
  }

  /** SET-08 step 1: the file as the request body (application/octet-stream). Creates nothing. */
  @Post('import/check')
  @HttpCode(200)
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  async check(@TenantCaller() auth: TenantAuth, @Req() request: ApiRequest) {
    return this.catalogue.checkImport(auth, await readFile(request));
  }

  /** SET-08 step 2, once the person has confirmed a clean check: the same file again. */
  @Post('import')
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  async import(@TenantCaller() auth: TenantAuth, @Req() request: ApiRequest) {
    return this.catalogue.import(auth, await readFile(request));
  }

  @Get(':id')
  @RequirePermission('station.setup')
  item(@TenantCaller() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.catalogue.item(auth, id);
  }

  @Post()
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  create(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    return this.catalogue.createItem(auth, parse(createItemInput, body));
  }

  @Patch(':id')
  @HttpCode(204)
  @RequireCompanyPermission('product.catalogue.manage')
  @RequireEntitlement('mart.pos')
  update(
    @TenantCaller() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.catalogue.updateItem(auth, id, parse(updateItemInput, body));
  }
}

const MAX_FILE_BYTES = 5_000_000;

async function readFile(request: ApiRequest): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Nest reads JSON and form bodies only, so a file's stream is still unread here.
  if (!request.readableEnded)
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_FILE_BYTES)
        throw new PayloadTooLargeException({
          code: 'FILE_TOO_LARGE',
          message: 'The file is larger than 5 MB. Split it into several.',
        });
      chunks.push(chunk);
    }
  return Buffer.concat(chunks);
}
