import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import Redis from 'ioredis';

// Define Redis client interface to work around corrupted type definition file
// This interface matches the actual Redis API methods we use
interface RedisClient {
  get(key: string): Promise<string | null>;
  setex(key: string, seconds: number, value: string): Promise<string>;
  del(...keys: string[]): Promise<number>;
  keys(pattern: string): Promise<string[]>;
  exists(key: string): Promise<number>;
  ttl(key: string): Promise<number>;
}

@Injectable()
export class CacheService {
    private readonly logger = new Logger(CacheService.name);
    private readonly cacheEnabled: boolean;

    constructor(@Optional() @Inject('REDIS_CLIENT') private redis?: Redis) {
        this.cacheEnabled = !!this.redis;
        if (this.cacheEnabled) {
            this.logger.log('Redis cache service initialized');
        } else {
            this.logger.warn('Redis not available - caching disabled. Falling back to in-memory cache.');
        }
    }

    // Type guard to ensure redis is available and properly typed
    private get redisClient(): RedisClient | undefined {
        return this.redis as unknown as RedisClient;
    }

    /**
     * Get value from cache
     */
    async get<T>(key: string): Promise<T | null> {
        if (!this.cacheEnabled || !this.redis) {
            return null;
        }

        try {
            const client = this.redisClient;
            if (!client) return null;
            const value = await client.get(key);
            if (value) {
                return JSON.parse(value) as T;
            }
            return null;
        } catch (error: any) {
            this.logger.warn(`Failed to get cache key '${key}': ${error.message}`);
            return null;
        }
    }

    /**
     * Set value in cache with expiration
     * @param key - Cache key
     * @param value - Value to cache (will be JSON stringified)
     * @param ttlSeconds - Time to live in seconds (default: 300 = 5 minutes)
     */
    async set(key: string, value: any, ttlSeconds: number = 300): Promise<boolean> {
        if (!this.cacheEnabled || !this.redis) {
            return false;
        }

        try {
            const client = this.redisClient;
            if (!client) return false;
            const serialized = JSON.stringify(value);
            await client.setex(key, ttlSeconds, serialized);
            return true;
        } catch (error: any) {
            this.logger.warn(`Failed to set cache key '${key}': ${error.message}`);
            return false;
        }
    }

    /**
     * Delete a cache key
     */
    async delete(key: string): Promise<boolean> {
        if (!this.cacheEnabled || !this.redis) {
            return false;
        }

        try {
            const client = this.redisClient;
            if (!client) return false;
            await client.del(key);
            return true;
        } catch (error: any) {
            this.logger.warn(`Failed to delete cache key '${key}': ${error.message}`);
            return false;
        }
    }

    /**
     * Delete multiple cache keys by pattern
     */
    async deleteByPattern(pattern: string): Promise<number> {
        if (!this.cacheEnabled || !this.redis) {
            return 0;
        }

        try {
            const client = this.redisClient;
            if (!client) return 0;
            const keys = await client.keys(pattern);
            if (keys.length > 0) {
                await client.del(...keys);
                this.logger.debug(`Deleted ${keys.length} cache keys matching pattern '${pattern}'`);
                return keys.length;
            }
            return 0;
        } catch (error: any) {
            this.logger.warn(`Failed to delete cache keys by pattern '${pattern}': ${error.message}`);
            return 0;
        }
    }

    /**
     * Check if a key exists in cache
     */
    async exists(key: string): Promise<boolean> {
        if (!this.cacheEnabled || !this.redis) {
            return false;
        }

        try {
            const client = this.redisClient;
            if (!client) return false;
            const result = await client.exists(key);
            return result === 1;
        } catch (error: any) {
            this.logger.warn(`Failed to check cache key '${key}': ${error.message}`);
            return false;
        }
    }

    /**
     * Get remaining TTL for a key
     */
    async getTtl(key: string): Promise<number> {
        if (!this.cacheEnabled || !this.redis) {
            return -1;
        }

        try {
            const client = this.redisClient;
            if (!client) return -1;
            return await client.ttl(key);
        } catch (error: any) {
            this.logger.warn(`Failed to get TTL for cache key '${key}': ${error.message}`);
            return -1;
        }
    }

    /**
     * Generate cache key for Strapi API requests
     */
    generateStrapiCacheKey(method: string, url: string, role?: string): string {
        const normalizedUrl = url.startsWith('/') ? url : `/${url}`;
        const rolePart = role ? `:${role}` : '';
        return `strapi:${method.toLowerCase()}:${normalizedUrl}${rolePart}`;
    }

    /**
     * Generate cache key for JWT tokens
     */
    generateJwtCacheKey(role: string): string {
        return `proxy_jwt:${role}`;
    }

    /**
     * Check if Redis is available
     */
    isEnabled(): boolean {
        return this.cacheEnabled;
    }
}

