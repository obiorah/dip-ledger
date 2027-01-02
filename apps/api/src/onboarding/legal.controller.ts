import { Controller, Get, NotFoundException, Param, Redirect } from '@nestjs/common';
import { LEGAL_DOCUMENTS } from '@dip-ledger/domain';
import { Public } from '../auth/decorators.js';

/** NFR-08: the station app knows only this API's address, so its links to our texts go through here. */
@Controller('legal')
export class LegalController {
  @Get(':document')
  @Public()
  @Redirect()
  page(@Param('document') document: string) {
    if (!(LEGAL_DOCUMENTS as string[]).includes(document)) throw new NotFoundException();
    return { url: new URL(`/legal/${document}`, process.env.APP_URL).toString(), statusCode: 302 };
  }
}
