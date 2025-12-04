# Redis Caching Setup for Rate Limiting Prevention

## Overview

Redis caching has been implemented to prevent rate limiting when making requests to Strapi. The system caches:
- **JWT Tokens** - Cached for 6 days (Strapi tokens expire in 7 days)
- **Strapi API Responses** - Cached with different TTLs based on endpoint type
- **Content Type Builder** - Cached for 1 hour (changes infrequently)
- **Regular API Content** - Cached for 5 minutes

## Features

### 1. Automatic Caching
- **GET requests** are automatically cached
- **POST/PUT/DELETE** operations invalidate related cache entries
- Cache keys include method, URL, and user role for proper isolation

### 2. Smart TTL (Time To Live)
- Content Type Builder endpoints: **1 hour** (schema changes infrequently)
- Regular API endpoints: **5 minutes** (content may change more often)
- JWT tokens: **6 days** (matches Strapi token expiration)

### 3. Graceful Fallback
- If Redis is unavailable, falls back to in-memory caching
- Application continues to work even without Redis
- Automatic retry and error handling

## Configuration

### Environment Variables

Add to your `.env` file:

```env
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=  # Optional, leave empty if no password
```

### Redis Installation

#### Windows
```powershell
# Using Chocolatey
choco install redis-64

# Or download from: https://github.com/microsoftarchive/redis/releases
```

#### macOS
```bash
brew install redis
brew services start redis
```

#### Linux
```bash
sudo apt-get install redis-server
sudo systemctl start redis
```

#### Docker
```bash
docker run -d -p 6379:6379 redis
```

## How It Works

### Request Flow

1. **GET Request Arrives**
   - Check Redis cache first
   - If cache HIT → Return cached response immediately
   - If cache MISS → Make request to Strapi

2. **Strapi Response**
   - Cache the response in Redis
   - Set appropriate TTL based on endpoint type
   - Return response to client

3. **Write Operations (POST/PUT/DELETE)**
   - Execute operation on Strapi
   - Invalidate related cache entries
   - Ensure fresh data on next read

### Cache Keys

Cache keys follow this pattern:
- JWT tokens: `proxy_jwt:{role}`
- API responses: `strapi:{method}:{url}:{role}`

Example:
- `proxy_jwt:admin`
- `strapi:get:/api/content-type-builder/content-types:viewer`

## Benefits

### 1. Rate Limiting Prevention
- Reduces number of requests to Strapi
- Cached responses don't count against rate limits
- Especially important for frequently accessed endpoints

### 2. Performance Improvement
- Cached responses return instantly
- Reduces latency for repeated requests
- Lower load on Strapi server

### 3. Cost Optimization
- Fewer API calls = lower costs
- Better resource utilization
- Improved scalability

## Cache Invalidation

### Automatic Invalidation
- Write operations (POST/PUT/DELETE) automatically invalidate related cache
- JWT tokens expire naturally after 6 days
- API responses expire based on TTL

### Manual Cache Clearing

You can clear cache programmatically:

```typescript
// Clear all Strapi cache
await proxyUserService.clearCache();

// Clear specific pattern
await proxyUserService.clearCache('strapi:get:/api/content-types*');

// Clear JWT cache for a role
await proxyUserService.clearJwtCache('admin');
```

## Monitoring

### Cache Statistics

Check Redis for cache statistics:

```bash
# Connect to Redis
redis-cli

# Check all keys
KEYS *

# Check specific pattern
KEYS strapi:*

# Get TTL for a key
TTL proxy_jwt:admin

# Get key count
DBSIZE
```

### Logs

The application logs cache operations:
- `Cache HIT` - Response served from cache
- `Cache MISS` - Request made to Strapi
- `Cached response` - New response cached
- `Invalidated cache` - Cache cleared after write operation

## Troubleshooting

### Redis Not Connecting

**Symptoms:**
- Logs show "Redis not available - caching disabled"
- Falls back to in-memory cache

**Solutions:**
1. Check Redis is running: `redis-cli ping` (should return `PONG`)
2. Verify connection settings in `.env`
3. Check firewall/network settings
4. Application will continue working with in-memory cache

### Cache Not Working

**Symptoms:**
- All requests go to Strapi
- No cache HIT messages in logs

**Solutions:**
1. Check Redis connection
2. Verify cache service is enabled
3. Check logs for Redis errors
4. Ensure GET requests are being made (only GET requests are cached)

### Stale Data

**Symptoms:**
- Seeing old data after updates

**Solutions:**
1. Cache automatically invalidates on write operations
2. If needed, manually clear cache: `await proxyUserService.clearCache()`
3. Reduce TTL for frequently changing endpoints

## Best Practices

1. **Monitor Cache Hit Rate**
   - High hit rate = good caching strategy
   - Low hit rate = may need to adjust TTL or cache more endpoints

2. **Adjust TTL Based on Data**
   - Static data (content types) → Longer TTL (1 hour)
   - Dynamic data (content items) → Shorter TTL (5 minutes)

3. **Monitor Redis Memory**
   - Set max memory policy if needed
   - Use `redis-cli INFO memory` to check usage

4. **Cache Warming** (Optional)
   - Pre-populate cache for frequently accessed endpoints
   - Reduces initial request latency

## Production Considerations

1. **Redis High Availability**
   - Use Redis Cluster or Sentinel for production
   - Configure replication for failover

2. **Memory Management**
   - Set `maxmemory` policy in Redis config
   - Use `allkeys-lru` for automatic eviction

3. **Monitoring**
   - Monitor Redis performance
   - Set up alerts for Redis failures
   - Track cache hit/miss ratios

4. **Security**
   - Use Redis password in production
   - Enable TLS for Redis connections
   - Restrict network access to Redis

## Summary

Redis caching is now fully integrated and will:
- ✅ Prevent rate limiting by caching responses
- ✅ Improve performance with instant cached responses
- ✅ Automatically invalidate cache on writes
- ✅ Gracefully fallback if Redis is unavailable
- ✅ Use smart TTLs based on endpoint type

The system is production-ready and will significantly reduce the number of requests to Strapi, preventing rate limiting issues.

