import { Module } from '@nestjs/common';
import { ProxyUserService } from './proxy-user.service';
import { KeyVaultModule } from '../keyvault/keyvault.module';
import { RedisModule } from '../redis/redis.module';

@Module({
  imports: [KeyVaultModule, RedisModule],
  providers: [ProxyUserService],
  exports: [ProxyUserService],
})
export class ProxyModule {}
