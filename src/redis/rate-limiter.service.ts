import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import Redis from 'ioredis';

// Define Redis client interface to work around corrupted type definition file
// This interface matches the actual Redis API methods we use
interface RedisClient {
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number>;
  zcard(key: string): Promise<number>;
  zrange(key: string, start: number, stop: number, withScores?: 'WITHSCORES'): Promise<string[]>;
  zadd(key: string, score: number, member: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  del(key: string): Promise<number>;
}

export interface RateLimitOptions {
  windowMs: number; // Time window in milliseconds
  maxRequests: number; // Maximum requests per window
  keyGenerator?: (request: any) => string; // Custom key generator
}

@Injectable()
export class RateLimiterService {
  private readonly logger = new Logger(RateLimiterService.name);
  private readonly enabled: boolean;

  constructor(@Optional() @Inject('REDIS_CLIENT') private redis?: Redis) {
    this.enabled = !!this.redis;
    if (this.enabled) {
      this.logger.log('Redis rate limiter service initialized');
    } else {
      this.logger.warn('Redis not available - rate limiting disabled');
    }
  }

  // Type guard to ensure redis is available and properly typed
  private get redisClient(): RedisClient | undefined {
    return this.redis as unknown as RedisClient;
  }

  /**
   * Sliding window rate limiting
   * Uses sorted sets in Redis to implement sliding window algorithm
   * 
   * @param key - Unique identifier for the rate limit (e.g., IP address, user ID)
   * @param windowMs - Time window in milliseconds
   * @param maxRequests - Maximum requests allowed in the window
   * @returns Object with allowed status and remaining requests
   */
  async checkRateLimit(
    key: string,
    windowMs: number,
    maxRequests: number,
  ): Promise<{ allowed: boolean; remaining: number; resetTime: number }> {
    if (!this.enabled || !this.redis) {
      // If Redis not available, allow all requests
      return { allowed: true, remaining: maxRequests, resetTime: Date.now() + windowMs };
    }

    try {
      const client = this.redisClient;
      if (!client) {
        return { allowed: true, remaining: maxRequests, resetTime: Date.now() + windowMs };
      }

      const now = Date.now();
      const windowStart = now - windowMs;
      const redisKey = `rate_limit:${key}`;

      // Remove old entries outside the window
      await client.zremrangebyscore(redisKey, 0, windowStart);

      // Count current requests in the window
      const currentCount = await client.zcard(redisKey);

      if (currentCount >= maxRequests) {
        // Rate limit exceeded
        // Get the oldest request time to calculate reset time
        const oldestRequest = await client.zrange(redisKey, 0, 0, 'WITHSCORES');
        const resetTime = oldestRequest.length > 0 
          ? parseInt(oldestRequest[1]) + windowMs 
          : now + windowMs;

        return {
          allowed: false,
          remaining: 0,
          resetTime,
        };
      }

      // Add current request to the sorted set
      // Use timestamp as score and a unique identifier as member
      const member = `${now}-${Math.random()}`;
      await client.zadd(redisKey, now, member);

      // Set expiration for the key (cleanup after window expires)
      await client.pexpire(redisKey, windowMs);

      const remaining = maxRequests - currentCount - 1;
      const resetTime = now + windowMs;

      return {
        allowed: true,
        remaining: Math.max(0, remaining),
        resetTime,
      };
    } catch (error: any) {
      this.logger.error(`Rate limit check failed for key ${key}: ${error.message}`);
      // On error, allow the request (fail open)
      return { allowed: true, remaining: maxRequests, resetTime: Date.now() + windowMs };
    }
  }

  /**
   * Get rate limit status without incrementing counter
   */
  async getRateLimitStatus(
    key: string,
    windowMs: number,
    maxRequests: number,
  ): Promise<{ remaining: number; resetTime: number }> {
    if (!this.enabled || !this.redis) {
      return { remaining: maxRequests, resetTime: Date.now() + windowMs };
    }

    try {
      const client = this.redisClient;
      if (!client) {
        return { remaining: maxRequests, resetTime: Date.now() + windowMs };
      }

      const now = Date.now();
      const windowStart = now - windowMs;
      const redisKey = `rate_limit:${key}`;

      // Remove old entries
      await client.zremrangebyscore(redisKey, 0, windowStart);

      // Count current requests
      const currentCount = await client.zcard(redisKey);
      const remaining = Math.max(0, maxRequests - currentCount);

      // Get reset time
      const oldestRequest = await client.zrange(redisKey, 0, 0, 'WITHSCORES');
      const resetTime = oldestRequest.length > 0
        ? parseInt(oldestRequest[1]) + windowMs
        : now + windowMs;

      return { remaining, resetTime };
    } catch (error: any) {
      this.logger.error(`Rate limit status check failed: ${error.message}`);
      return { remaining: maxRequests, resetTime: Date.now() + windowMs };
    }
  }

  /**
   * Reset rate limit for a key
   */
  async resetRateLimit(key: string): Promise<boolean> {
    if (!this.enabled || !this.redis) {
      return false;
    }

    try {
      const client = this.redisClient;
      if (!client) return false;
      const redisKey = `rate_limit:${key}`;
      await client.del(redisKey);
      return true;
    } catch (error: any) {
      this.logger.error(`Failed to reset rate limit for ${key}: ${error.message}`);
      return false;
    }
  }

  /**
   * Check if rate limiter is enabled
   */
  isEnabled(): boolean {
    return this.enabled;
  }
}

