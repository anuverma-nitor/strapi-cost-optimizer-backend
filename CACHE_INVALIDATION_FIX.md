# Cache Invalidation Fix

## Problem

When data was deleted from Strapi (e.g., via `DELETE /api/categories/123`), the cached data was still being returned when fetching the list (e.g., `GET /api/categories`). This happened because the cache invalidation pattern wasn't comprehensive enough to catch all related cache entries.

## Root Cause

The cache invalidation logic had these issues:

1. **Single Pattern**: Only used one pattern `strapi:*:${url}*` which didn't cover all cases
2. **No List Invalidation**: When deleting a specific item, the list endpoint cache wasn't invalidated
3. **URL Variations**: Didn't handle URLs with/without trailing slashes or query parameters

## Solution

Enhanced the cache invalidation logic in `ProxyUserService.forwardRequestToStrapi()` to:

### 1. Multiple Invalidation Patterns

Now invalidates using multiple patterns:

```typescript
// Pattern 1: Exact URL match
// Matches: strapi:get:/api/categories/123:viewer
`strapi:*:${urlWithoutQuery}*`

// Pattern 2: Base endpoint (for list operations)
// If deleting /api/categories/123, also invalidate /api/categories list
// Matches: strapi:get:/api/categories:viewer
`strapi:*:${basePath}*`

// Pattern 3: URL with trailing slash
// Matches: strapi:get:/api/categories/:viewer
`strapi:*:${urlWithoutQuery}/*`
```

### 2. Smart URL Parsing

- Removes query parameters for pattern matching
- Extracts base path when deleting specific items
- Handles URLs with/without leading slashes

### 3. Comprehensive Logging

- Logs how many cache entries were deleted
- Shows which patterns were tried
- Helps with debugging cache issues

## Example Scenarios

### Scenario 1: Delete Specific Item

**Request**: `DELETE /api/categories/123`

**Cache Keys Invalidated**:
- `strapi:get:/api/categories/123:viewer` ✅
- `strapi:get:/api/categories/123:admin` ✅
- `strapi:get:/api/categories:viewer` ✅ (list endpoint)
- `strapi:get:/api/categories:admin` ✅ (list endpoint)
- `strapi:get:/api/categories?page=1:viewer` ✅ (with query params)

### Scenario 2: Create New Item

**Request**: `POST /api/categories`

**Cache Keys Invalidated**:
- `strapi:get:/api/categories:viewer` ✅ (list endpoint)
- `strapi:get:/api/categories:admin` ✅ (list endpoint)
- `strapi:get:/api/categories?page=1:viewer` ✅ (with query params)

### Scenario 3: Update Item

**Request**: `PUT /api/categories/123`

**Cache Keys Invalidated**:
- `strapi:get:/api/categories/123:viewer` ✅ (specific item)
- `strapi:get:/api/categories/123:admin` ✅ (specific item)
- `strapi:get:/api/categories:viewer` ✅ (list endpoint)
- `strapi:get:/api/categories:admin` ✅ (list endpoint)

## Testing

### Test Case: Delete and Verify Cache Cleared

1. **Get list** (caches the response):
   ```bash
   GET http://localhost:3001/api/categories
   # Response cached for 5 minutes
   ```

2. **Delete an item**:
   ```bash
   DELETE http://localhost:3001/api/categories/123
   # Cache invalidated for /api/categories/*
   ```

3. **Get list again** (should show updated data):
   ```bash
   GET http://localhost:3001/api/categories
   # Cache MISS → Fresh data from Strapi → Item 123 is gone ✅
   ```

### Verify Cache Invalidation

Check logs for:
```
✓ Cache invalidated: 4 entries deleted for /api/categories/123 after DELETE operation
```

## Additional Helper Method

Added `clearCacheForEndpoint()` method for manual cache clearing:

```typescript
// Clear all cache for /api/categories endpoint
await proxyUserService.clearCacheForEndpoint('/api/categories');
```

This is useful for:
- Manual cache clearing via admin panel
- Bulk operations
- When you know cache is stale

## Cache Key Format

Cache keys follow this format:
```
strapi:{method}:{url}:{role}
```

Examples:
- `strapi:get:/api/categories:viewer`
- `strapi:get:/api/categories/123:admin`
- `strapi:get:/api/categories?page=1&limit=10:editor`

## Benefits

✅ **Accurate Data**: Cache is properly invalidated after write operations
✅ **List Updates**: Deleting/updating items also invalidates list cache
✅ **Multiple Roles**: Invalidates cache for all roles
✅ **Query Params**: Handles URLs with query parameters
✅ **Comprehensive**: Covers all URL variations

## Summary

The cache invalidation now properly handles:
- ✅ Specific item operations (GET/PUT/DELETE /api/categories/123)
- ✅ List endpoint operations (GET /api/categories)
- ✅ URLs with query parameters
- ✅ URLs with/without trailing slashes
- ✅ All user roles (viewer, editor, author, admin)

**Result**: When data is deleted, updated, or created, the cache is immediately invalidated, ensuring users always see fresh data! 🎉

