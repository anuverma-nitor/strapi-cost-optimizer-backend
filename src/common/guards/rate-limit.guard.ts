import { Injectable, ExecutionContext, HttpException, HttpStatus, CanActivate, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RateLimiterService } from '../../redis/rate-limiter.service';
import { Request } from 'express';

export const RATE_LIMIT_KEY = 'rateLimit';
export interface RateLimitMetadata {
    windowMs: number;
    maxRequests: number;
    message?: string;
}

/**
 * Decorator to set rate limit on endpoints
 * @param windowMs - Time window in milliseconds
 * @param maxRequests - Maximum requests per window
 * @param message - Custom error message
 * 
 * @example
 * @RateLimit(60000, 10) // 10 requests per minute
 * @Get('endpoint')
 */
export const RateLimit = (windowMs: number, maxRequests: number, message?: string) => {
    return SetMetadata(RATE_LIMIT_KEY, { windowMs, maxRequests, message } as RateLimitMetadata);
};

@Injectable()
export class RateLimitGuard implements CanActivate {
    constructor(
        private rateLimiterService: RateLimiterService,
        private reflector: Reflector,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        // Get rate limit metadata from decorator
        const metadata = this.reflector.get<RateLimitMetadata>(
            RATE_LIMIT_KEY,
            context.getHandler(),
        ) || this.reflector.get<RateLimitMetadata>(RATE_LIMIT_KEY, context.getClass());

        // If no rate limit configured, allow
        if (!metadata) {
            return true;
        }

        // If rate limiter not enabled, allow
        if (!this.rateLimiterService.isEnabled()) {
            return true;
        }

        const request = context.switchToHttp().getRequest<Request>();
        const key = this.generateKey(request, metadata);

        const result = await this.rateLimiterService.checkRateLimit(
            key,
            metadata.windowMs,
            metadata.maxRequests,
        );

        if (!result.allowed) {
            const resetTime = new Date(result.resetTime).toISOString();
            const message = metadata.message || `Rate limit exceeded. Try again after ${resetTime}`;

            throw new HttpException(
                {
                    statusCode: HttpStatus.TOO_MANY_REQUESTS,
                    message,
                    retryAfter: Math.ceil((result.resetTime - Date.now()) / 1000), // Seconds until reset
                    resetTime: result.resetTime,
                },
                HttpStatus.TOO_MANY_REQUESTS,
            );
        }

        // Add rate limit headers to response
        const response = context.switchToHttp().getResponse();
        response.setHeader('X-RateLimit-Limit', metadata.maxRequests);
        response.setHeader('X-RateLimit-Remaining', result.remaining);
        response.setHeader('X-RateLimit-Reset', result.resetTime);

        return true;
    }

    /**
     * Generate rate limit key based on request
     * Uses IP address by default, can be customized per endpoint
     */
    private generateKey(request: Request, metadata: RateLimitMetadata): string {
        // Try to get user ID if authenticated
        const userId = (request as any).user?.userId;
        if (userId) {
            return `user:${userId}`;
        }

        // Fallback to IP address
        const ip = this.getClientIp(request);
        return `ip:${ip}`;
    }

    /**
     * Get client IP address from request
     */
    private getClientIp(request: Request): string {
        return (
            (request.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
            (request.headers['x-real-ip'] as string) ||
            request.ip ||
            request.socket.remoteAddress ||
            'unknown'
        );
    }
}

