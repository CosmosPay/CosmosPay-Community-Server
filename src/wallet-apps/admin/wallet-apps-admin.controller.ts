import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { AdminPrincipal } from '@/admin/admin-auth';
import { AdminReadAuditInterceptor } from '@/admin/admin-read-audit.interceptor';
import { CurrentAdmin } from '@/common/decorators/current-admin.decorator';
import { AdminGuard } from '@/common/guards/admin.guard';
import {
  AdminWalletAppsQueryDto,
  ApproveWalletAppDto,
  RejectWalletAppDto,
} from '@/wallet-apps/admin/wallet-apps-admin.dto';
import { WalletAppsAdminService } from '@/wallet-apps/admin/wallet-apps-admin.service';

/**
 * The shared app review, under the core's `/v1/admin` prefix and behind the same
 * console-only guard and read-audit interceptor as the core admin controller.
 * Excluded from the OpenAPI contract, like the rest of `/v1/admin`.
 */
@ApiExcludeController()
@UseInterceptors(AdminReadAuditInterceptor)
@UseGuards(AdminGuard)
@Controller({ path: 'admin', version: '1' })
export class WalletAppsAdminController {
  constructor(private readonly admin: WalletAppsAdminService) {}

  @Get('wallet-apps')
  list(@Query() q: AdminWalletAppsQueryDto) {
    return this.admin.list(q);
  }

  @Post('wallet-apps/:id/approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @CurrentAdmin() actor: AdminPrincipal,
    @Param('id') id: string,
    @Body() dto: ApproveWalletAppDto,
  ) {
    return this.admin.approve(id, actor, dto.expectedUpdatedAt);
  }

  @Post('wallet-apps/:id/reject')
  @HttpCode(HttpStatus.OK)
  reject(
    @CurrentAdmin() actor: AdminPrincipal,
    @Param('id') id: string,
    @Body() dto: RejectWalletAppDto,
  ) {
    return this.admin.reject(id, dto.note, actor, dto.expectedUpdatedAt);
  }
}
