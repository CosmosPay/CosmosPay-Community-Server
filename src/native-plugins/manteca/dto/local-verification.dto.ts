import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  DOCUMENT_FILE_NAME_RE,
  DOCUMENT_SIDES,
  LOCAL_PAYMENTS_COUNTRIES,
  type DocumentSide,
  type LocalPaymentsCountry,
} from '@/native-plugins/manteca/manteca.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/**
 * One line a person typed: no control character, no line or paragraph
 * separator, no bidirectional mark, override or isolate.
 */
const SINGLE_LINE_RE =
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  /^[^\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/;

/** An email the partner accepts: printable ASCII only (it refuses look-alikes and control characters). */
const PRINTABLE_ASCII_RE = /^[\x21-\x7e]+$/;

/** A tax id as people write it: digits, with dots, dashes or spaces between them. */
const TAX_ID_RE = /^[0-9][0-9.\- ]{4,22}[0-9]$/;

const MARITAL_STATUSES = [
  'Soltero',
  'Casado',
  'Divorciado',
  'Viudo',
  'Otros',
] as const;

const SEXES = ['F', 'M', 'X'] as const;

@ApiSchema({ description: 'The person’s home address.' })
export class VerificationAddressDto {
  @ApiProperty({ example: 'Av. Siempre Viva', description: 'The street.' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  @Matches(SINGLE_LINE_RE)
  street!: string;

  @ApiPropertyOptional({ example: '742', description: 'The street number.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  @Matches(SINGLE_LINE_RE)
  numeration?: string;

  @ApiPropertyOptional({ example: '3', description: 'The floor.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  @Matches(SINGLE_LINE_RE)
  floor?: string;

  @ApiPropertyOptional({ example: 'B', description: 'The apartment.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  @Matches(SINGLE_LINE_RE)
  apartment?: string;

  @ApiPropertyOptional({
    example: 'Palermo',
    description: 'The city or locality.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  @Matches(SINGLE_LINE_RE)
  locality?: string;

  @ApiPropertyOptional({
    example: 'Buenos Aires',
    description: 'The province or state.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  @Matches(SINGLE_LINE_RE)
  province?: string;

  @ApiPropertyOptional({ example: '1425', description: 'The postal code.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(16)
  @Matches(SINGLE_LINE_RE)
  postalCode?: string;
}

@ApiSchema({
  description:
    'The person’s own data and declarations. In Argentina most of it is read from official records by the tax id, so it may be left out; elsewhere the partner may ask for it before the person can operate (`pendingTasks`).',
})
export class VerificationPersonalDataDto {
  @ApiProperty({
    example: 'Ana',
    description: 'Given names, as on the document.',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(SINGLE_LINE_RE)
  name!: string;

  @ApiProperty({
    example: 'García',
    description: 'Surnames, as on the document.',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(SINGLE_LINE_RE)
  surname!: string;

  @ApiProperty({
    example: 'F',
    enum: SEXES,
    description: 'As on the document.',
  })
  @Transform(upper)
  @IsIn(SEXES)
  sex!: (typeof SEXES)[number];

  @ApiProperty({
    example: 'Software developer',
    description: 'Occupation, free text.',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  @Matches(SINGLE_LINE_RE)
  work!: string;

  @ApiProperty({
    example: '1990-01-31',
    description: 'Date of birth, `YYYY-MM-DD`.',
  })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  birthDate!: string;

  @ApiProperty({ example: '+5491123456789', description: 'Phone number.' })
  @Transform(trim)
  @IsString()
  @Matches(/^\+?[0-9][0-9 ()-]{5,24}$/)
  phoneNumber!: string;

  @ApiProperty({
    example: 'Argentina',
    description: 'Nationality, the country’s full name.',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  @Matches(SINGLE_LINE_RE)
  nationality!: string;

  @ApiProperty({
    example: 'Soltero',
    enum: MARITAL_STATUSES,
    description: 'Marital status, in the partner’s own words.',
  })
  @IsIn(MARITAL_STATUSES)
  maritalStatus!: (typeof MARITAL_STATUSES)[number];

  @ApiProperty({
    example: false,
    description:
      'Whether the person is a politically exposed person. `true` is final: a PEP needs proof of funds before operating.',
  })
  @IsBoolean()
  isPep!: boolean;

  @ApiProperty({
    example: false,
    description: 'Whether the person is a foreign politically exposed person.',
  })
  @IsBoolean()
  isFep!: boolean;

  @ApiProperty({
    example: false,
    description: 'Whether the person is a United States person for FATCA.',
  })
  @IsBoolean()
  isFacta!: boolean;

  @ApiPropertyOptional({ type: () => VerificationAddressDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VerificationAddressDto)
  address?: VerificationAddressDto;
}

/** What a person sends to start their verification. */
@ApiSchema({
  description:
    'Who is being verified: one person, by their country, tax id and email. Sent to the regional payments partner; only the country and the last three digits of the tax id are kept here.',
})
export class StartVerificationDto {
  @ApiProperty({
    example: 'AR',
    enum: LOCAL_PAYMENTS_COUNTRIES,
    description:
      'The country whose local money the person will use (ISO 3166-1 alpha-2).',
  })
  @Transform(upper)
  @IsIn(LOCAL_PAYMENTS_COUNTRIES)
  country!: LocalPaymentsCountry;

  @ApiProperty({
    example: '20-12345678-6',
    description:
      'The person’s national tax id in that country (a CUIT/CUIL in Argentina, a CPF in Brazil), with or without dots, dashes or spaces.',
  })
  @Transform(trim)
  @IsString()
  @Matches(TAX_ID_RE, {
    message: 'taxId must be digits, with dots, dashes or spaces between them',
  })
  taxId!: string;

  @ApiProperty({
    example: 'ana@example.com',
    description:
      'The person’s email, printable ASCII only. One person per email.',
  })
  @Transform(trim)
  @IsEmail()
  @MaxLength(254)
  @Matches(PRINTABLE_ASCII_RE, { message: 'email must be printable ASCII' })
  email!: string;

  @ApiPropertyOptional({ type: () => VerificationPersonalDataDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => VerificationPersonalDataDto)
  personalData?: VerificationPersonalDataDto;
}

/** Which side of the identity document is about to be uploaded. */
@ApiSchema({
  description:
    'One side of the identity document. Send `FRONT` and `BACK`; a one-page document (a passport) sends the same image as both.',
})
export class DocumentUploadDto {
  @ApiProperty({ example: 'FRONT', enum: DOCUMENT_SIDES })
  @Transform(upper)
  @IsIn(DOCUMENT_SIDES)
  side!: DocumentSide;

  @ApiProperty({
    example: 'dni-front.jpg',
    description:
      'The file’s name: letters, digits, dots, dashes or underscores, ending in `.jpg`, `.jpeg`, `.png`, `.pdf`, `.heic` or `.webp` (the extension must be the file’s).',
  })
  @Transform(trim)
  @IsString()
  @Matches(DOCUMENT_FILE_NAME_RE, {
    message:
      'fileName must be letters, digits, dots, dashes or underscores ending in .jpg, .jpeg, .png, .pdf, .heic or .webp',
  })
  fileName!: string;
}
