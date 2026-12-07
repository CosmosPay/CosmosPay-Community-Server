import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  DOCUMENT_SIDES,
  LOCAL_PAYMENTS_COUNTRIES,
  MANTECA_TASKS,
  VERIFICATION_STATUSES,
  VERIFICATION_TASK_STATUSES,
} from '@/native-plugins/manteca/manteca.constants';

const TASK_NAMES = Object.values(MANTECA_TASKS);

@ApiSchema({
  description:
    'One step of the person’s verification at the regional payments partner.',
})
export class VerificationTaskEntity {
  @ApiProperty({ example: 'identity_document', enum: TASK_NAMES })
  task!: string;

  @ApiProperty({
    example: true,
    description: 'Whether the person must complete it before operating.',
  })
  required!: boolean;

  @ApiProperty({ example: 'pending', enum: VERIFICATION_TASK_STATUSES })
  status!: string;
}

@ApiSchema({
  description:
    'Where the account holder’s identity verification stands on the key’s network. The partner runs it; this mirrors what it reported.',
})
export class VerificationEntity {
  @ApiProperty({
    example: 'onboarding',
    enum: VERIFICATION_STATUSES,
    description:
      '`none` until a verification is started, `onboarding` while required tasks are left (see `pendingTasks`), `active` once the person may operate, `inactive` when the partner disabled them (a politically exposed person waiting for documentation reads the same).',
  })
  status!: string;

  @ApiPropertyOptional({
    example: 'AR',
    enum: LOCAL_PAYMENTS_COUNTRIES,
    nullable: true,
    description: 'The country it was started for; null with `none`.',
  })
  country!: string | null;

  @ApiPropertyOptional({
    example: '006',
    nullable: true,
    description: 'The last three digits of the tax id; null with `none`.',
  })
  taxIdHint!: string | null;

  @ApiProperty({ type: [VerificationTaskEntity] })
  tasks!: VerificationTaskEntity[];

  @ApiProperty({
    example: ['identity_document'],
    type: [String],
    description:
      'The required tasks not yet completed. `identity_document` is done by uploading both sides of the document (`POST /v1/local-payments/verification/documents`).',
  })
  pendingTasks!: string[];

  @ApiPropertyOptional({
    example: '2026-12-03T12:00:00.000Z',
    nullable: true,
    description: 'When this last changed; null with `none`.',
  })
  updatedAt!: Date | null;
}

@ApiSchema({
  description:
    'Where to upload one side of the identity document: `PUT` the file’s bytes to `uploadUrl` within `expiresInSeconds`. The file goes straight to the partner, never through Cosmos Pay.',
})
export class DocumentUploadEntity {
  @ApiProperty({ example: 'FRONT', enum: DOCUMENT_SIDES })
  side!: string;

  @ApiProperty({ example: 'PUT', enum: ['PUT'] })
  method!: string;

  @ApiProperty({
    example: 'https://storage.example.com/documents/upload?signature=abc',
    description: 'A one-time link; ask for a new one for every attempt.',
  })
  uploadUrl!: string;

  @ApiProperty({ example: 90 })
  expiresInSeconds!: number;
}
