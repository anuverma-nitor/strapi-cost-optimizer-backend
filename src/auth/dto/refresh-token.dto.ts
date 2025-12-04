import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class RefreshTokenDto {
  @ApiProperty({
    description: 'Current JWT token to refresh (optional if sent in Authorization header)',
    required: false,
  })
  @IsOptional()
  @IsString()
  token?: string;
}

