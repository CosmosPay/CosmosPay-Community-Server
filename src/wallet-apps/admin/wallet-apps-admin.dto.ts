import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AdminPageQueryDto } from '@/admin/dto/admin-list.query.dto';
import {
  WALLET_APP_REVIEW_NOTE_MAX_CHARS,
  WALLET_APP_REVIEW_NOTE_MIN_CHARS,
  WALLET_APP_REVIEWS,
  type WalletAppReviewWire,
} from '@/wallet-apps/wallet-apps.constants';

/** `GET /v1/admin/wallet-apps`: the shared apps, by review, a page at a time. */
export class AdminWalletAppsQueryDto extends AdminPageQueryDto {
  @IsOptional()
  @IsIn(WALLET_APP_REVIEWS)
  review?: WalletAppReviewWire;
}

/**
 * `POST /v1/admin/wallet-apps/{id}/approve`. `expectedUpdatedAt` is the
 * `updatedAt` the reviewer saw: an app its developer changed since is not
 * decided on blind (409).
 */
export class ApproveWalletAppDto {
  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string;
}

/** `POST /v1/admin/wallet-apps/{id}/reject`: why, which the developer reads. */
export class RejectWalletAppDto extends ApproveWalletAppDto {
  @IsString()
  @MinLength(WALLET_APP_REVIEW_NOTE_MIN_CHARS)
  @MaxLength(WALLET_APP_REVIEW_NOTE_MAX_CHARS)
  note!: string;
}
