import { Module, Global } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { CacheService } from './cache.service';
import { RateLimiterService } from './rate-limiter.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: 'REDIS_CLIENT',
      useFactory: (configService: ConfigService) => {
        const host = configService.get('REDIS_HOST') || 'localhost';
        const port = configService.get('REDIS_PORT') || 6379;
        const password = configService.get('REDIS_PASSWORD');

        const redis = new Redis({
          host,
          port: Number(port),
          password: password || undefined,
          retryStrategy: (times) => {
            const delay = Math.min(times * 50, 2000);
            return delay;
          },
          maxRetriesPerRequest: 3,
          enableReadyCheck: true,
          lazyConnect: true,
        });

        redis.on('connect', () => {
          console.log('✓ Redis connected');
        });

        redis.on('error', (error) => {
          console.error('Redis connection error:', error.message);
        });

        redis.on('ready', () => {
          console.log('✓ Redis ready');
        });

        return redis;
      },
      inject: [ConfigService],
    },
    CacheService,
    RateLimiterService,
  ],
  exports: ['REDIS_CLIENT', CacheService, RateLimiterService],
})
export class RedisModule { }
