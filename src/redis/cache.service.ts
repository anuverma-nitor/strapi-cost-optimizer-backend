import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import Redis from 'ioredis';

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

    /**
     * Get value from cache
     */
    async get<T>(key: string): Promise<T | null> {
        if (!this.cacheEnabled || !this.redis) {
            return null;
        }

        try {
            const value = await this.redis.get(key);
            if (value) {
                return JSON.parse(value) as T;
            }
            return null;
        } catch (error) {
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
            const serialized = JSON.stringify(value);
            await this.redis.setex(key, ttlSeconds, serialized);
            return true;
        } catch (error) {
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
            await this.redis.del(key);
            return true;
        } catch (error) {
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
            const keys = await this.redis.keys(pattern);
            if (keys.length > 0) {
                await this.redis.del(...keys);
                this.logger.debug(`Deleted ${keys.length} cache keys matching pattern '${pattern}'`);
                return keys.length;
            }
            return 0;
        } catch (error) {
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
            const result = await this.redis.exists(key);
            return result === 1;
        } catch (error) {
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
            return await this.redis.ttl(key);
        } catch (error) {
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

