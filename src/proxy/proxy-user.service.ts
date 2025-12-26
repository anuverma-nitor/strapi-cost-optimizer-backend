import { Injectable, Logger, OnApplicationBootstrap, Inject, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import axios, { AxiosInstance } from 'axios';
import * as FormData from 'form-data';
import { KeyVaultService } from '../keyvault/keyvault.service';
import { CacheService } from '../redis/cache.service';
import { jwtDecode } from 'jwt-decode';

interface ProxyUser {
  email: string; // Admin users use email for login
  password: string;
  role: string[];
}

interface CachedJWT {
  token: string;
  expiresAt: number; // Timestamp when token expires
}

@Injectable()
export class ProxyUserService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProxyUserService.name);
  private strapiClient: AxiosInstance;
  private strapiUrl: string;
  // In-memory cache for JWTs (will replace with Redis later)
  private jwtCache: Map<string, CachedJWT> = new Map();
  // Role-based API Tokens for /api/* endpoints (created in Strapi Admin → Settings → API Tokens)
  private apiTokens: Map<string, string> = new Map();
  private proxyUsers: ProxyUser[] = [
    { email: process.env.STRAPI_SUPER_ADMIN_PROXY_EMAIL, password: process.env.STRAPI_SUPER_ADMIN_PROXY_PASSWORD, role: ['Super Admin', 'admin', 'editor', 'author', 'viewer'] as string[] },

  ];

  constructor(
    private configService: ConfigService,
    private keyVaultService: KeyVaultService,
    @Optional() @Inject('REDIS_CLIENT') private redis?: Redis,
    private cacheService?: CacheService,
  ) {
    this.strapiUrl = this.configService.get<string>('STRAPI_URL') || 'http://localhost:1337';
    this.strapiClient = axios.create({
      baseURL: this.strapiUrl,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }

  async onApplicationBootstrap() {
    // Initialize API tokens from Key Vault or .env
    // We use onApplicationBootstrap to ensure KeyVaultService is fully initialized
    await this.initializeApiTokens();
  }

  private async initializeApiTokens() {
    try {
      const adminToken = await this.keyVaultService.getStrapiApiTokenAdmin();
      const editorToken = await this.keyVaultService.getStrapiApiTokenEditor();
      const authorToken = await this.keyVaultService.getStrapiApiTokenAuthor();
      const viewerToken = await this.keyVaultService.getStrapiApiTokenViewer();

      this.apiTokens.set('admin', adminToken || '');
      this.apiTokens.set('editor', editorToken || '');
      this.apiTokens.set('author', authorToken || '');
      this.apiTokens.set('viewer', viewerToken || '');

      this.logger.log('API tokens initialized from Key Vault or .env');
    } catch (error) {
      this.logger.error(`Failed to initialize API tokens: ${error.message}`);
      // Fallback to empty tokens if initialization fails
      this.apiTokens.set('admin', '');
      this.apiTokens.set('editor', '');
      this.apiTokens.set('author', '');
      this.apiTokens.set('viewer', '');
    }
  }


  private async authenticateProxyUser(proxyUser: ProxyUser): Promise<string> {
    try {
      // Use /admin/login for admin users (Strapi Admin Panel)
      // This gives us admin JWT tokens for all Strapi API calls


      const response = await this.strapiClient.post('/admin/login', {
        email: "anu.verma@nitorinfotech.com",
        password: "Anu@@123##",
      });
      // const response = await this.strapiClient.post('/admin/login', {
      //   email: proxyUser.email,
      //   password: proxyUser.password,
      // });


      // Handle different response formats from Strapi admin login
      const token = response.data?.data?.token || response.data?.token;

      if (!token) {
        this.logger.error('Strapi admin login response:', JSON.stringify(response.data, null, 2));
        throw new Error('No JWT token received from Strapi admin login');
      }

      return token;
    } catch (error) {
      const errorMessage = error.response?.data?.error?.message
        || error.response?.data?.message
        || error.message;
      throw new Error(`Failed to authenticate proxy user ${proxyUser.email}: ${errorMessage}`);
    }
  }

  /**
   * Refresh JWT token using Strapi's /admin/access-token endpoint
   * This endpoint requires a valid (non-expired) token to get a new one
   */
  private async refreshProxyJWT(currentToken: string, role: string): Promise<string | null> {
    try {
      this.logger.log(`Refreshing JWT for role ${role}...`);

      const response = await this.strapiClient.post(
        '/admin/access-token',
        {},
        {
          headers: {
            Authorization: `Bearer ${currentToken}`,
          },
        }
      );

      const newToken = response.data?.data?.token || response.data?.token;

      if (newToken) {
        this.logger.log(`✓ Successfully refreshed JWT for role ${role}`);
        return newToken;
      }

      this.logger.warn(`Failed to refresh JWT for role ${role}: No token in response`);
      return null;
    } catch (error) {
      const errorMessage = error.response?.data?.error?.message
        || error.response?.data?.message
        || error.message;
      this.logger.warn(`Failed to refresh JWT for role ${role}: ${errorMessage}`);
      return null;
    }
  }

  /**
   * Check if token is about to expire within the given threshold
   */
  private isTokenAboutToExpire(jwt: string, thresholdSeconds: number = 60): boolean {
    try {
      const decoded: any = jwtDecode(jwt);
      if (!decoded.exp) return true;

      const now = Math.floor(Date.now() / 1000);
      const timeUntilExpiry = decoded.exp - now;

      return timeUntilExpiry <= thresholdSeconds;
    } catch (err) {
      return true; // If can't decode, consider it expired
    }
  }

  private async cacheProxyJWT(role: string, jwt: string) {
    const key = this.cacheService?.generateJwtCacheKey(role) || `proxy_jwt:${role}`;

    // -----------------------------------------------------------
    // 1. Decode JWT
    // -----------------------------------------------------------
    let decoded: any;
    try {
      decoded = jwtDecode(jwt); // contains { exp: <timestamp>, ... }
    } catch (err) {
      this.logger.error(`Failed to decode JWT: ${err.message}`);
      return;
    }

    if (!decoded.exp) {
      this.logger.error("JWT does not include 'exp'. Cannot cache.");
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const ttlSeconds = decoded.exp - now;

    // -----------------------------------------------------------
    // 2. If token is already expired → don't cache, will re-authenticate
    // -----------------------------------------------------------
    if (ttlSeconds <= 0) {
      this.logger.warn(
        `JWT for role ${role} is expired. exp=${decoded.exp}, now=${now}. Will re-authenticate on next request.`
      );
      return;
    }

    // -----------------------------------------------------------
    // Prepare data object
    // -----------------------------------------------------------
    const data = {
      token: jwt,
      expiresAt: decoded.exp * 1000, // convert sec → ms
    };

    // -----------------------------------------------------------
    // 3. Try Redis Cache
    // -----------------------------------------------------------
    if (this.cacheService?.isEnabled()) {
      try {
        await this.cacheService.set(key, data, ttlSeconds);
        this.logger.log(
          `Cached JWT for role ${role} in Redis (TTL = ${ttlSeconds}s)`
        );
        return;
      } catch (err) {
        this.logger.warn(
          `Failed to cache JWT in Redis: ${err.message}. Falling back to memory.`
        );
      }
    }

    // -----------------------------------------------------------
    // 4. Fallback: In-memory cache
    // -----------------------------------------------------------
    this.jwtCache.set(role, data);

    this.logger.log(
      `Cached JWT for role ${role} in memory (TTL = ${ttlSeconds}s)`
    );
  }

  // private async cacheProxyJWT(role: string, jwt: string) {
  //   const key = this.cacheService?.generateJwtCacheKey(role) || `proxy_jwt:${role}`;
  //   const ttlSeconds = 6 * 24 * 60 * 60; // 6 days (Strapi JWTs typically expire in 7 days)

  //   // Try Redis first
  //   if (this.cacheService?.isEnabled()) {
  //     try {
  //       await this.cacheService.set(key, { token: jwt, expiresAt: Date.now() + (ttlSeconds * 1000) }, ttlSeconds);
  //       this.logger.log(`Cached JWT for role ${role} in Redis (expires in 6 days)`);
  //       return;
  //     } catch (error) {
  //       this.logger.warn(`Failed to cache JWT in Redis: ${error.message}. Falling back to in-memory cache.`);
  //     }
  //   }

  //   // Fallback to in-memory cache
  //   const expiresAt = Date.now() + (ttlSeconds * 1000);
  //   this.jwtCache.set(role, {
  //     token: jwt,
  //     expiresAt: expiresAt,
  //   });
  //   this.logger.log(`Cached JWT for role ${role} in memory (expires in 6 days)`);
  // }

  async getProxyJWT(role: string): Promise<string> {
    const key = this.cacheService?.generateJwtCacheKey(role) || `proxy_jwt:${role}`;
    let jwt: string | null = null;
    const REFRESH_THRESHOLD_SECONDS = 60; // Refresh if token expires within 1 minute

    // Try Redis first
    if (this.cacheService?.isEnabled()) {
      try {
        const cached = await this.cacheService.get<CachedJWT>(key);
        if (cached) {
          // Check if token is still valid (not expired)
          if (Date.now() < cached.expiresAt) {
            jwt = cached.token;
            this.logger.debug(`Using cached JWT for role ${role} from Redis`);
          } else {
            // Token expired, remove from cache
            await this.cacheService.delete(key);
            this.logger.log(`Cached JWT for role ${role} expired, will re-authenticate`);
          }
        }
      } catch (error) {
        this.logger.warn(`Redis error when checking JWT for ${role}: ${error.message}. Checking in-memory cache...`);
      }
    }

    // Fallback to in-memory cache
    if (!jwt) {
      const cached = this.jwtCache.get(role);
      if (cached) {
        // Check if token is still valid (not expired)
        if (Date.now() < cached.expiresAt) {
          jwt = cached.token;
          this.logger.debug(`Using cached JWT for role ${role} from memory`);
        } else {
          // Token expired, remove from cache
          this.jwtCache.delete(role);
          this.logger.log(`Cached JWT for role ${role} expired, will re-authenticate`);
        }
      }
    }

    // -----------------------------------------------------------
    // Proactive Token Refresh: If token is about to expire within 1 minute
    // -----------------------------------------------------------
    if (jwt && this.isTokenAboutToExpire(jwt, REFRESH_THRESHOLD_SECONDS)) {
      this.logger.log(`JWT for role ${role} is about to expire within ${REFRESH_THRESHOLD_SECONDS}s, refreshing...`);

      const refreshedToken = await this.refreshProxyJWT(jwt, role);

      if (refreshedToken) {
        jwt = refreshedToken;
        await this.cacheProxyJWT(role, jwt);
        this.logger.log(`✓ Proactively refreshed and cached JWT for role ${role}`);
      } else {
        // Refresh failed, token might still be valid for a bit
        // If it's truly expired, the next block will re-authenticate
        this.logger.warn(`Failed to refresh JWT for role ${role}, will try re-authentication if needed`);

        // If token is actually expired (not just about to expire), clear it
        if (this.isTokenAboutToExpire(jwt, 0)) {
          jwt = null;
          // Clear from caches
          if (this.cacheService?.isEnabled()) {
            await this.cacheService.delete(key);
          }
          this.jwtCache.delete(role);
        }
      }
    }

    // If JWT not found in cache or expired, authenticate the proxy user and cache it
    if (!jwt) {
      this.logger.log(`JWT not found in cache for role ${role}, authenticating proxy user...`);
      const proxyUser = this.proxyUsers.find((u) => u.role.includes(role));

      if (proxyUser) {
        try {
          jwt = await this.authenticateProxyUser(proxyUser);
          await this.cacheProxyJWT(role, jwt);
          this.logger.log(`✓ Authenticated and cached JWT for proxy user ${proxyUser.email} (${role})`);
        } catch (error) {
          throw new Error(`Failed to authenticate proxy user for role ${role}: ${error.message}`);
        }
      }
    }

    return jwt;
  }

  /**
   * Get API token for a specific role
   * @param role - User role (admin, editor, author, viewer)
   * @returns API token for the role, or null if not configured
   */
  private getApiTokenForRole(role: string): string | null {
    // Map role to API token
    // Normalize role name (handle variations like 'super admin', 'Super Admin', etc.)
    let roleKey = role;

    // Handle role name variations
    if (role.toLowerCase() === 'super admin') {
      roleKey = 'admin';
    } else if (role.toLowerCase() === 'editor') {
      roleKey = 'editor';
    } else if (role.toLowerCase() === 'author') {
      roleKey = 'author';
    } else if (role.toLowerCase() === 'viewer') {
      roleKey = 'viewer';
    }


    const apiToken = this.apiTokens.get(roleKey);
    return apiToken && apiToken.trim() !== '' ? apiToken : null;
  }

  async forwardRequestToStrapi(
    method: string,
    url: string,
    data?: any,
    proxyRole: string = 'Viewer',
  ) {
    // Check cache for GET requests (to avoid rate limiting)
    const isGetRequest = method.toUpperCase() === 'GET';
    const isWriteOperation = !isGetRequest; // POST, PUT, DELETE, PATCH
    // const shouldCache = isGetRequest && this.cacheService?.isEnabled();

    // PROACTIVE: Invalidate cache BEFORE write operations to ensure fresh data
    // if (isWriteOperation && this.cacheService?.isEnabled()) {
    //   await this.invalidateCacheForUrl(url, method);
    // }

    // if (shouldCache) {
    //   const cacheKey = this.cacheService.generateStrapiCacheKey(method, url, proxyRole);
    //   try {
    //     const cachedResponse = await this.cacheService.get(cacheKey);
    //     if (cachedResponse) {
    //       this.logger.debug(`Cache HIT for ${method} ${url} (role: ${proxyRole})`);
    //       return cachedResponse;
    //     }
    //     this.logger.debug(`Cache MISS for ${method} ${url} (role: ${proxyRole})`);
    //   } catch (error) {
    //     this.logger.warn(`Cache check failed for ${url}: ${error.message}`);
    //   }
    // }

    // For /api/* endpoints, use role-based API token if available
    // For /admin/* endpoints, use admin JWT token
    // Special case: content-type-builder endpoints require admin access
    let authToken: string;
    const isContentTypeBuilder = url.includes('/content-type-builder/');
    const isAdminEndpoint = url.includes('/admin/');

    if (isAdminEndpoint) {
      // Use admin JWT token for /admin/* endpoints
      authToken = await this.getProxyJWT(proxyRole);
      this.logger.debug(`Using admin JWT token for ${url}`);
    } else if (isContentTypeBuilder) {
      // IMPORTANT: content-type-builder endpoints require admin privileges in Strapi 5.x
      // These endpoints are used to manage content type schemas, which is an admin function.
      // Viewer/Editor/Author tokens don't have access to plugin endpoints like content-type-builder.
      // Try admin API token first, fallback to admin JWT if not available
      const adminApiToken = this.getApiTokenForRole('admin');
      if (adminApiToken) {
        authToken = adminApiToken;
        this.logger.debug(`Using admin API token for content-type-builder endpoint: ${url}`);
      } else {
        // Fallback to admin JWT token (from proxy user)
        authToken = await this.getProxyJWT('Super Admin');
        this.logger.debug(`Using admin JWT token for content-type-builder endpoint: ${url}`);
      }
    } else if (url.includes('/api/')) {
      // Get role-based API token for regular /api/* endpoints
      const apiToken = this.getApiTokenForRole(proxyRole);
      if (apiToken) {
        authToken = apiToken;
        this.logger.debug(`Using ${proxyRole} API token for ${url}`);
      } else {
        // Fallback to JWT token if API token not configured
        authToken = await this.getProxyJWT(proxyRole);
        this.logger.debug(`API token not configured for ${proxyRole}, using JWT token for ${url}`);
      }
    } else {
      // Default: use admin JWT token
      authToken = await this.getProxyJWT(proxyRole);
      this.logger.debug(`Using admin JWT token for ${url}`);
    }

    // Build headers with proper content type for API requests
    const headers: any = {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    };

    // For Strapi 5.x API endpoints, might need additional headers
    // Some endpoints require specific headers for proper authentication
    if (url.includes('/api/')) {
      headers['Accept'] = 'application/json';
    }
    console.log('headers..........................', headers);

    const response = await this.strapiClient({
      method: method as any,
      url: url.startsWith('/') ? url : `/${url}`,
      data,
      headers,
    }).catch((error) => {
      // Log detailed error for debugging
      if (error.response) {
        this.logger.error(`Strapi API Error (${error.response.status}):`, {
          url: url,
          status: error.response.status,
          statusText: error.response.statusText,
          data: error.response.data,
          headers: error.response.headers,
        });
      } else {
        this.logger.error(`Strapi API Error:`, error.message);
      }
      throw error;
    });

    const responseData = response.data;

    // Cache successful GET responses to avoid rate limiting
    // if (shouldCache && responseData) {
    //   const cacheKey = this.cacheService.generateStrapiCacheKey(method, url, proxyRole);
    //   // Different TTL based on endpoint type
    //   let ttlSeconds = 60; // Default 1 minutes

    //   if (isContentTypeBuilder) {
    //     // Content types change infrequently, cache longer
    //     ttlSeconds = 3600; // 1 hour
    //   } else if (url.includes('/api/')) {
    //     // Regular API content, cache for 5 minutes
    //     ttlSeconds = 60; // 1 minutes
    //   }

    //   try {
    //     await this.cacheService.set(cacheKey, responseData, ttlSeconds);
    //     this.logger.debug(`Cached response for ${method} ${url} (TTL: ${ttlSeconds}s)`);
    //   } catch (error) {
    //     this.logger.warn(`Failed to cache response for ${url}: ${error.message}`);
    //   }
    // }

    // // REACTIVE: Invalidate cache AFTER write operations (double-check)
    // if (isWriteOperation && this.cacheService?.isEnabled()) {
    //   await this.invalidateCacheForUrl(url, method);
    // }

    return responseData;
  }

  async uploadFileinStrapi(
    method: string,
    url: string,
    file: Express.Multer.File,
    fileInfo?: { name?: string; folder?: number | null; caption?: string; alternativeText?: string },
    proxyRole: string = 'Viewer',
  ) {
    // Get admin JWT token for upload
    const authToken = await this.getProxyJWT('Super Admin');

    // Create FormData with the file
    const formData = new FormData();

    // Add the file buffer with proper filename and mimetype
    // Strapi expects 'files' field for the actual file
    formData.append('files', file.buffer, {
      filename: file.originalname,
      contentType: file.mimetype,
    });

    // Add fileInfo if provided (optional metadata)
    if (fileInfo) {
      formData.append('fileInfo', JSON.stringify(fileInfo));
    }

    // Build headers - FormData sets its own Content-Type with boundary
    const headers: any = {
      Authorization: `Bearer ${authToken}`,
      ...formData.getHeaders(), // This adds the correct Content-Type with boundary
    };

    console.log('Upload headers:', headers);
    console.log('Uploading file:', file.originalname, 'size:', file.size, 'type:', file.mimetype);

    const response = await this.strapiClient.post(url, formData, { headers }).catch((error) => {
      // Log detailed error for debugging
      if (error.response) {
        this.logger.error(`Strapi Upload Error (${error.response.status}):`, {
          url: url,
          status: error.response.status,
          statusText: error.response.statusText,
          data: error.response.data,
          headers: error.response.headers,
        });
      } else {
        this.logger.error(`Strapi Upload Error:`, error.message);
      }
      throw error;
    });

    // Return only the data, not the full axios response (which has circular references)
    return response.data;
  }

  getStrapiUrl(): string {
    return this.strapiUrl;
  }

  /**
   * Clear cache for a specific URL pattern
   */
  async clearCache(pattern?: string): Promise<number> {
    if (!this.cacheService?.isEnabled()) {
      return 0;
    }

    if (pattern) {
      return await this.cacheService.deleteByPattern(pattern);
    } else {
      // Clear all Strapi-related cache
      return await this.cacheService.deleteByPattern('strapi:*');
    }
  }

  /**
   * Clear cache for a specific endpoint (e.g., '/api/categories')
   * This will invalidate both the endpoint and any specific items under it
   * @param endpoint - The endpoint URL (e.g., '/api/categories' or 'api/categories')
   * @returns Number of cache entries deleted
   */
  async clearCacheForEndpoint(endpoint: string): Promise<number> {
    if (!this.cacheService?.isEnabled()) {
      return 0;
    }

    try {
      // Normalize URL
      const normalizedUrl = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
      const urlWithoutQuery = normalizedUrl.split('?')[0];

      // Build patterns similar to invalidation logic
      const patterns = [
        `strapi:*:${urlWithoutQuery}*`,
        `strapi:*:${urlWithoutQuery}/*`,
      ];

      let totalDeleted = 0;
      for (const pattern of patterns) {
        const deleted = await this.cacheService.deleteByPattern(pattern);
        totalDeleted += deleted;
      }

      if (totalDeleted > 0) {
        this.logger.log(`Cleared ${totalDeleted} cache entries for endpoint: ${endpoint}`);
      }

      return totalDeleted;
    } catch (error) {
      this.logger.warn(`Failed to clear cache for endpoint ${endpoint}: ${error.message}`);
      return 0;
    }
  }

  /**
   * Clear JWT cache for a specific role
   */
  async clearJwtCache(role: string): Promise<boolean> {
    const key = this.cacheService?.generateJwtCacheKey(role) || `proxy_jwt:${role}`;

    // Clear from Redis
    if (this.cacheService?.isEnabled()) {
      await this.cacheService.delete(key);
    }

    // Clear from in-memory cache
    this.jwtCache.delete(role);

    return true;
  }

  /**
   * Invalidate cache for a URL (used for write operations)
   * This method handles all cache invalidation patterns
   * @param url - The URL to invalidate cache for
   * @param method - HTTP method (for logging)
   * @returns Number of cache entries deleted
   */
  private async invalidateCacheForUrl(url: string, method: string): Promise<number> {
    if (!this.cacheService?.isEnabled()) {
      return 0;
    }

    try {
      // Normalize URL (ensure leading slash, remove query params for pattern matching)
      const normalizedUrl = url.startsWith('/') ? url : `/${url}`;
      const urlWithoutQuery = normalizedUrl.split('?')[0]; // Remove query parameters

      // Build invalidation patterns
      const patterns: string[] = [];

      // Pattern 1: Exact URL match (for specific item operations)
      // Matches: strapi:get:/api/categories/123:viewer
      patterns.push(`strapi:*:${urlWithoutQuery}*`);

      // Pattern 2: Base endpoint match (for list operations)
      // If deleting/updating /api/categories/123, also invalidate /api/categories list
      // If creating via POST /api/categories, invalidate /api/categories list
      // Matches: strapi:get:/api/categories:viewer, strapi:get:/api/categories?page=1:viewer
      const urlParts = urlWithoutQuery.split('/').filter(p => p); // Remove empty parts

      if (urlParts.length > 2) {
        // Has ID (e.g., /api/categories/123) -> invalidate list endpoint
        const basePath = '/' + urlParts.slice(0, -1).join('/'); // /api/categories
        patterns.push(`strapi:*:${basePath}*`);
      } else if (urlParts.length === 2 && method.toUpperCase() === 'POST') {
        // POST to list endpoint (e.g., POST /api/categories) -> invalidate list
        // This handles the case where new data is created
        patterns.push(`strapi:*:${urlWithoutQuery}*`);
      }

      // Pattern 3: All variations of the endpoint (with/without trailing slash)
      // Matches both /api/categories and /api/categories/
      if (!urlWithoutQuery.endsWith('/')) {
        patterns.push(`strapi:*:${urlWithoutQuery}/*`);
      }

      // Pattern 4: For /api/* endpoints, also invalidate all query parameter variations
      // This ensures cache is cleared for paginated results, filtered results, etc.
      if (urlWithoutQuery.includes('/api/')) {
        // Get base path without any ID
        const baseApiPath = urlParts.length > 2
          ? '/' + urlParts.slice(0, 2).join('/')  // /api/categories (from /api/categories/123)
          : urlWithoutQuery;                        // /api/categories (already base)

        // Invalidate all variations with query params
        patterns.push(`strapi:*:${baseApiPath}?*`);
        patterns.push(`strapi:*:${baseApiPath}/*?*`);
      }

      // Remove duplicates and invalid patterns
      const uniquePatterns = [...new Set(patterns.filter(p => p && !p.includes('undefined') && p.length > 0))];

      let totalDeleted = 0;
      for (const pattern of uniquePatterns) {
        const deleted = await this.cacheService.deleteByPattern(pattern);
        totalDeleted += deleted;
        if (deleted > 0) {
          this.logger.debug(`Invalidated ${deleted} cache entries matching pattern: ${pattern}`);
        }
      }

      if (totalDeleted > 0) {
        this.logger.log(`✓ Cache invalidated: ${totalDeleted} entries deleted for ${url} (${method})`);
      } else {
        this.logger.debug(`No cache entries found to invalidate for ${url} (patterns tried: ${uniquePatterns.join(', ')})`);
      }

      return totalDeleted;
    } catch (error) {
      this.logger.warn(`Failed to invalidate cache for ${url}: ${error.message}`);
      return 0;
    }
  }

  async getRelationData(url: string, role: string) {
    const apiToken = await this.getProxyJWT(role);

    console.log("apiToken.............", apiToken);
    console.log("url.............", url);
    const headers: any = {
      Authorization: `Bearer ${apiToken}`,
    };
    const response = await this.strapiClient.get(url, { headers }).catch((error) => {
      this.logger.error(`Strapi API Error:`, error);
      throw error;
    });
    console.log("getRelationData response.............", response.data);
    return response?.data?.results || [];
  }
}
