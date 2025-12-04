# ProxyUserService - Complete Explanation

## Overview

The `ProxyUserService` is a **cost-optimization service** that acts as a smart proxy between your NestJS backend and Strapi CMS. Instead of creating a Strapi user for every application user, it uses a small pool of **proxy users** (typically 4-5 users) to handle all Strapi API requests. This dramatically reduces Strapi licensing costs.

## Key Concept: Proxy User Pool

**Problem**: If you have 1000 application users, you'd need 1000 Strapi users (expensive!)

**Solution**: Use only 4-5 proxy users in Strapi:
- `admin_proxy` - Full admin access
- `editor_proxy` - Can edit all content
- `author_proxy` - Can create/edit own content
- `viewer_proxy` - Read-only access

**How it works**: When an application user makes a request, the service:
1. Identifies the user's role (admin, editor, author, viewer)
2. Uses the corresponding proxy user's credentials
3. Caches the proxy user's JWT token
4. Forwards the request to Strapi with the proxy token

---

## Architecture & Components

### 1. Interfaces

```typescript
interface ProxyUser {
  email: string;    // Strapi admin user email
  password: string; // Strapi admin user password
  role: string;     // Role: 'Super Admin', 'Editor', etc.
}

interface CachedJWT {
  token: string;      // JWT token from Strapi
  expiresAt: number;  // Expiration timestamp
}
```

### 2. Key Properties

- **`strapiClient`**: Axios instance configured to communicate with Strapi
- **`jwtCache`**: In-memory Map storing JWT tokens (fallback if Redis unavailable)
- **`apiTokens`**: Map storing role-based API tokens from Azure Key Vault or .env
- **`proxyUsers`**: Array of proxy user credentials (currently only Super Admin)

---

## Initialization Flow

### Step 1: Constructor (`constructor()`)
```typescript
constructor(
  private configService: ConfigService,
  private keyVaultService: KeyVaultService,
  @Optional() @Inject('REDIS_CLIENT') private redis?: Redis,
  private cacheService?: CacheService,
)
```

**What happens**:
1. Gets Strapi URL from config (default: `http://localhost:1337`)
2. Creates Axios client with base URL and JSON headers
3. Injects optional Redis client and CacheService

### Step 2: Application Bootstrap (`onApplicationBootstrap()`)
```typescript
async onApplicationBootstrap() {
  await this.initializeApiTokens();
}
```

**What happens**:
- Called automatically when NestJS app starts
- Initializes API tokens from Azure Key Vault or .env file
- Ensures KeyVaultService is fully initialized first

### Step 3: Initialize API Tokens (`initializeApiTokens()`)
```typescript
private async initializeApiTokens() {
  const adminToken = await this.keyVaultService.getStrapiApiTokenAdmin();
  const editorToken = await this.keyVaultService.getStrapiApiTokenEditor();
  const authorToken = await this.keyVaultService.getStrapiApiTokenAuthor();
  const viewerToken = await this.keyVaultService.getStrapiApiTokenViewer();
  
  this.apiTokens.set('admin', adminToken || '');
  this.apiTokens.set('editor', editorToken || '');
  this.apiTokens.set('author', authorToken || '');
  this.apiTokens.set('viewer', viewerToken || '');
}
```

**What happens**:
1. Retrieves API tokens from Azure Key Vault (or falls back to .env)
2. Stores tokens in `apiTokens` Map for quick lookup
3. These tokens are used for `/api/*` endpoints in Strapi 5.x

---

## Authentication Flow

### 1. Get Proxy JWT (`getProxyJWT(role: string)`)

This is the **main method** for getting authentication tokens. It implements a smart caching strategy:

```typescript
async getProxyJWT(role: string): Promise<string>
```

**Flow**:

```
┌─────────────────────────────────────────┐
│ 1. Check Redis Cache                    │
│    - Key: proxy_jwt:{role}              │
│    - If found & not expired → Return    │
└─────────────────────────────────────────┘
              ↓ (if not found)
┌─────────────────────────────────────────┐
│ 2. Check In-Memory Cache                │
│    - Check jwtCache Map                 │
│    - If found & not expired → Return    │
└─────────────────────────────────────────┘
              ↓ (if not found)
┌─────────────────────────────────────────┐
│ 3. Authenticate Proxy User              │
│    - Find proxy user for role           │
│    - Call authenticateProxyUser()       │
│    - Cache the new JWT                  │
│    - Return JWT                          │
└─────────────────────────────────────────┘
```

**Detailed Steps**:

1. **Check Redis Cache** (lines 133-150)
   - Uses `CacheService` to get cached JWT
   - Checks if token is expired (`Date.now() < cached.expiresAt`)
   - If expired, deletes from cache
   - If valid, returns immediately

2. **Check In-Memory Cache** (lines 153-166)
   - Fallback if Redis unavailable
   - Checks `jwtCache` Map
   - Same expiration check

3. **Authenticate & Cache** (lines 169-184)
   - Finds proxy user for the role
   - Calls `authenticateProxyUser()` to get new JWT
   - Caches the JWT (Redis + in-memory)
   - Returns the JWT

### 2. Authenticate Proxy User (`authenticateProxyUser()`)

```typescript
private async authenticateProxyUser(proxyUser: ProxyUser): Promise<string>
```

**What happens**:
1. Makes POST request to Strapi `/admin/login` endpoint
2. Sends email and password
3. Extracts JWT token from response (handles different Strapi response formats)
4. Returns the token

**Response Handling**:
- Handles both `response.data.data.token` and `response.data.token` formats
- Logs full response if token not found (for debugging)

### 3. Cache Proxy JWT (`cacheProxyJWT()`)

```typescript
private async cacheProxyJWT(role: string, jwt: string)
```

**What happens**:
1. **Try Redis first** (lines 109-117)
   - Stores JWT with 6-day TTL (Strapi tokens expire in 7 days)
   - Stores as object: `{ token, expiresAt }`

2. **Fallback to in-memory** (lines 119-125)
   - If Redis fails, stores in `jwtCache` Map
   - Same expiration logic

**TTL**: 6 days (518,400 seconds) - slightly less than Strapi's 7-day expiration

---

## Request Forwarding Logic

### Main Method: `forwardRequestToStrapi()`

This is the **core method** that handles all Strapi API requests:

```typescript
async forwardRequestToStrapi(
  method: string,      // HTTP method (GET, POST, PUT, DELETE)
  url: string,         // Strapi endpoint URL
  data?: any,          // Request body (for POST/PUT)
  proxyRole: string = 'Viewer', // User's role
)
```

### Flow Diagram

```
┌─────────────────────────────────────────────────┐
│ 1. Check Cache (GET requests only)             │
│    - Generate cache key                        │
│    - Check Redis for cached response           │
│    - If HIT → Return cached data               │
└─────────────────────────────────────────────────┘
              ↓ (if MISS or not GET)
┌─────────────────────────────────────────────────┐
│ 2. Determine Authentication Token              │
│    Based on URL pattern:                        │
│                                                  │
│    /admin/* → Admin JWT token                  │
│    /content-type-builder/* → Admin API token    │
│    /api/* → Role-based API token                │
│    Other → Admin JWT token                     │
└─────────────────────────────────────────────────┘
              ↓
┌─────────────────────────────────────────────────┐
│ 3. Forward Request to Strapi                    │
│    - Add Authorization header                   │
│    - Add Content-Type header                   │
│    - Make HTTP request                          │
└─────────────────────────────────────────────────┘
              ↓
┌─────────────────────────────────────────────────┐
│ 4. Cache Response (GET requests)               │
│    - Content-type-builder: 1 hour TTL           │
│    - Regular API: 5 minutes TTL                │
└─────────────────────────────────────────────────┘
              ↓
┌─────────────────────────────────────────────────┐
│ 5. Invalidate Cache (POST/PUT/DELETE)          │
│    - Delete related cache entries              │
│    - Pattern: strapi:*:{url}*                  │
└─────────────────────────────────────────────────┘
```

### Step-by-Step Breakdown

#### Step 1: Cache Check (lines 223-239)

```typescript
const isGetRequest = method.toUpperCase() === 'GET';
const shouldCache = isGetRequest && this.cacheService?.isEnabled();

if (shouldCache) {
  const cacheKey = this.cacheService.generateStrapiCacheKey(method, url, proxyRole);
  const cachedResponse = await this.cacheService.get(cacheKey);
  if (cachedResponse) {
    return cachedResponse; // Cache HIT - return immediately
  }
}
```

**Purpose**: Avoid rate limiting by serving cached responses for GET requests

#### Step 2: Determine Auth Token (lines 241-274)

This is the **smart routing logic**:

```typescript
let authToken: string;
const isContentTypeBuilder = url.includes('/content-type-builder/');
const isAdminEndpoint = url.includes('/admin/');

if (isAdminEndpoint) {
  // /admin/* endpoints → Use admin JWT token
  authToken = await this.getProxyJWT(proxyRole);
  
} else if (isContentTypeBuilder) {
  // /content-type-builder/* → Admin API token or admin JWT
  // IMPORTANT: These endpoints require admin privileges in Strapi 5.x
  const adminApiToken = this.getApiTokenForRole('admin');
  authToken = adminApiToken || await this.getProxyJWT('Super Admin');
  
} else if (url.includes('/api/')) {
  // /api/* endpoints → Role-based API token
  authToken = this.getApiTokenForRole(proxyRole);
  
} else {
  // Default → Admin JWT token
  authToken = await this.getProxyJWT(proxyRole);
}
```

**Why different tokens?**:
- **Admin endpoints** (`/admin/*`): Require admin JWT tokens (from proxy user login)
- **Content-type-builder**: Admin-only plugin endpoints (need admin privileges)
- **API endpoints** (`/api/*`): Can use role-based API tokens (more efficient)
- **Other**: Default to admin JWT for safety

#### Step 3: Forward Request (lines 276-308)

```typescript
const headers = {
  Authorization: `Bearer ${authToken}`,
  'Content-Type': 'application/json',
  'Accept': 'application/json', // For /api/* endpoints
};

const response = await this.strapiClient({
  method: method as any,
  url: url.startsWith('/') ? url : `/${url}`,
  data,
  headers,
});
```

**Error Handling**:
- Logs detailed error information (status, data, headers)
- Re-throws error for upstream handling

#### Step 4: Cache Response (lines 312-332)

```typescript
if (shouldCache && responseData) {
  const cacheKey = this.cacheService.generateStrapiCacheKey(method, url, proxyRole);
  let ttlSeconds = 300; // Default 5 minutes
  
  if (isContentTypeBuilder) {
    ttlSeconds = 3600; // 1 hour (content types change infrequently)
  } else if (url.includes('/api/')) {
    ttlSeconds = 300; // 5 minutes (regular content)
  }
  
  await this.cacheService.set(cacheKey, responseData, ttlSeconds);
}
```

**Caching Strategy**:
- **Content-type-builder**: 1 hour (schema changes rarely)
- **Regular API**: 5 minutes (content may change more often)
- **Other**: 5 minutes default

#### Step 5: Invalidate Cache (lines 334-344)

```typescript
if (!isGetRequest && this.cacheService?.isEnabled()) {
  // Invalidate related cache entries
  const pattern = `strapi:*:${url}*`;
  await this.cacheService.deleteByPattern(pattern);
}
```

**Purpose**: Ensure fresh data after write operations (POST/PUT/DELETE)

---

## Token Management

### Get API Token for Role (`getApiTokenForRole()`)

```typescript
private getApiTokenForRole(role: string): string | null
```

**What it does**:
1. Normalizes role name (handles variations like "Super Admin" → "admin")
2. Looks up token in `apiTokens` Map
3. Returns token if found and not empty, otherwise `null`

**Role Mapping**:
- `"Super Admin"` → `"admin"`
- `"Editor"` → `"editor"`
- `"Author"` → `"author"`
- `"Viewer"` → `"viewer"`

---

## Cache Management

### Clear Cache (`clearCache()`)

```typescript
async clearCache(pattern?: string): Promise<number>
```

**What it does**:
- If pattern provided: Deletes cache entries matching pattern
- If no pattern: Clears all Strapi-related cache (`strapi:*`)
- Returns number of keys deleted

**Use cases**:
- Manual cache invalidation
- After bulk operations
- When content structure changes

### Clear JWT Cache (`clearJwtCache()`)

```typescript
async clearJwtCache(role: string): Promise<boolean>
```

**What it does**:
- Clears JWT cache for a specific role
- Removes from both Redis and in-memory cache
- Forces re-authentication on next request

**Use cases**:
- When proxy user password changes
- When you want to force token refresh
- Security-related cache clearing

---

## Key Features

### 1. **Dual Caching Strategy**
- **Primary**: Redis (shared across instances, persistent)
- **Fallback**: In-memory Map (works if Redis unavailable)

### 2. **Smart Token Selection**
- Uses API tokens for `/api/*` endpoints (more efficient)
- Uses JWT tokens for `/admin/*` endpoints (required)
- Automatically uses admin tokens for admin-only endpoints

### 3. **Automatic Token Refresh**
- Checks expiration before use
- Automatically re-authenticates when expired
- Caches new tokens immediately

### 4. **Rate Limiting Prevention**
- Caches GET responses
- Different TTLs based on endpoint type
- Automatic cache invalidation on writes

### 5. **Error Resilience**
- Graceful fallback if Redis unavailable
- Detailed error logging
- Continues working even if caching fails

---

## Example Usage Flow

### Scenario: User requests content list

1. **Frontend** → `GET /api/content-types` (user role: "editor")

2. **ContentController** → Calls `ProxyUserService.forwardRequestToStrapi()`

3. **ProxyUserService**:
   - Checks cache: MISS
   - Determines token: Uses editor API token (for `/api/*`)
   - Forwards: `GET http://localhost:1337/api/content-types` with editor token
   - Receives: Content types list
   - Caches: Response for 5 minutes
   - Returns: Content types to controller

4. **Next request** (within 5 minutes):
   - Checks cache: HIT
   - Returns: Cached response immediately (no Strapi call)

### Scenario: Admin creates content type

1. **Frontend** → `POST /api/content-type-builder/content-types` (user role: "admin")

2. **ProxyUserService**:
   - Checks cache: N/A (POST request)
   - Determines token: Uses admin API token (content-type-builder requires admin)
   - Forwards: `POST http://localhost:1337/api/content-type-builder/content-types`
   - Receives: Success response
   - Invalidates: Related cache entries
   - Returns: Success to controller

---

## Configuration

### Environment Variables

```env
# Strapi URL
STRAPI_URL=http://localhost:1337

# Proxy User Credentials (for /admin/* endpoints)
STRAPI_SUPER_ADMIN_PROXY_EMAIL=admin_proxy@strapi.local
STRAPI_SUPER_ADMIN_PROXY_PASSWORD=AdminProxy123!

# API Tokens (for /api/* endpoints) - stored in Azure Key Vault or .env
STRAPI_API_TOKEN_ADMIN=...
STRAPI_API_TOKEN_EDITOR=...
STRAPI_API_TOKEN_AUTHOR=...
STRAPI_API_TOKEN_VIEWER=...
```

---

## Benefits

✅ **Cost Optimization**: Only 4-5 Strapi users instead of thousands
✅ **Performance**: JWT caching reduces authentication overhead
✅ **Rate Limiting**: Response caching prevents hitting Strapi rate limits
✅ **Scalability**: Works with unlimited application users
✅ **Security**: Centralized authentication management
✅ **Resilience**: Graceful degradation if Redis unavailable

---

## Summary

The `ProxyUserService` is a **smart, cost-optimized proxy** that:
1. Uses a small pool of proxy users for all Strapi requests
2. Intelligently selects tokens based on endpoint type
3. Caches JWTs and API responses to improve performance
4. Automatically handles token expiration and refresh
5. Prevents rate limiting through intelligent caching

This architecture allows you to scale to thousands of application users while maintaining only a few Strapi users, dramatically reducing licensing costs!

