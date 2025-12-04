# Token Refresh & Session Extension Implementation

## Overview

A **token refresh mechanism** has been implemented to allow users to extend their JWT tokens before expiration. This prevents users from being logged out unexpectedly and provides a seamless authentication experience.

## Features

✅ **Token Refresh Endpoint** - Refresh JWT tokens before expiration
✅ **Automatic Validation** - Validates user still exists and is not blocked
✅ **Session Extension** - Optionally extends user sessions
✅ **Rate Limited** - Protected against abuse (10 requests per minute)
✅ **Flexible Token Input** - Accepts token in body or Authorization header

## How It Works

### Token Refresh Flow

1. **Client detects token near expiration** (e.g., within 24 hours)
2. **Calls refresh endpoint** with current token
3. **Server validates token** (even if expired)
4. **Verifies user** still exists and is not blocked
5. **Issues new token** with extended expiration
6. **Returns new token** with expiration information

### Example Request

```bash
# Using Authorization header
POST /api/auth/refresh
Authorization: Bearer <current-jwt-token>

# Or using body
POST /api/auth/refresh
Content-Type: application/json
{
  "token": "<current-jwt-token>"
}
```

### Example Response

```json
{
  "jwt": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresAt": 1701234567890,
  "expiresIn": 604800
}
```

- **jwt**: New JWT token with extended expiration
- **expiresAt**: Timestamp when token expires (milliseconds)
- **expiresIn**: Seconds until expiration

## API Endpoint

### POST `/api/auth/refresh`

**Description**: Refresh JWT token before expiration

**Rate Limit**: 10 requests per minute

**Request Headers** (Optional):
```
Authorization: Bearer <current-jwt-token>
```

**Request Body** (Optional):
```json
{
  "token": "<current-jwt-token>"
}
```

**Note**: Token can be provided either in the Authorization header or in the request body.

**Response 200**:
```json
{
  "jwt": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expiresAt": 1701234567890,
  "expiresIn": 604800
}
```

**Response 401**:
```json
{
  "statusCode": 401,
  "message": "Invalid token" | "User not found" | "Account is blocked"
}
```

**Response 429**:
```json
{
  "statusCode": 429,
  "message": "Too many refresh attempts. Please try again later."
}
```

## Implementation Details

### AuthService Methods

#### `refreshToken(currentToken: string, userId?: string)`

Refreshes a JWT token by:
1. Verifying the current token (allows expired tokens)
2. Validating user exists and is not blocked
3. Generating a new token with extended expiration
4. Returning new token and expiration info

#### `isTokenNearExpiration(token: string, thresholdMs?: number): boolean`

Checks if a token is close to expiration (within threshold).
- Default threshold: 24 hours
- Returns `true` if token expires within threshold

### TokenRefreshGuard

Optional guard that allows requests with tokens that are close to expiration. This enables the refresh endpoint to work even when tokens are near expiration.

## Frontend Integration

### Automatic Token Refresh

Frontend should implement automatic token refresh:

```typescript
// Example: Check token expiration before each request
async function refreshTokenIfNeeded() {
  const token = localStorage.getItem('jwt');
  if (!token) return null;

  // Decode token to check expiration
  const payload = JSON.parse(atob(token.split('.')[1]));
  const expirationTime = payload.exp * 1000; // Convert to milliseconds
  const now = Date.now();
  const timeUntilExpiration = expirationTime - now;
  
  // Refresh if expires within 24 hours
  if (timeUntilExpiration < 24 * 60 * 60 * 1000 && timeUntilExpiration > 0) {
    try {
      const response = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      
      if (response.ok) {
        const data = await response.json();
        localStorage.setItem('jwt', data.jwt);
        return data.jwt;
      }
    } catch (error) {
      console.error('Token refresh failed:', error);
    }
  }
  
  return token;
}

// Use before API calls
async function apiCall(url: string) {
  const token = await refreshTokenIfNeeded();
  return fetch(url, {
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });
}
```

### Axios Interceptor Example

```typescript
import axios from 'axios';

// Add request interceptor to refresh token before requests
axios.interceptors.request.use(async (config) => {
  const token = localStorage.getItem('jwt');
  
  if (token) {
    // Check if token is near expiration
    const payload = JSON.parse(atob(token.split('.')[1]));
    const expirationTime = payload.exp * 1000;
    const timeUntilExpiration = expirationTime - Date.now();
    
    // Refresh if expires within 24 hours
    if (timeUntilExpiration < 24 * 60 * 60 * 1000 && timeUntilExpiration > 0) {
      try {
        const response = await axios.post('/api/auth/refresh', {}, {
          headers: { 'Authorization': `Bearer ${token}` },
        });
        
        localStorage.setItem('jwt', response.data.jwt);
        config.headers['Authorization'] = `Bearer ${response.data.jwt}`;
      } catch (error) {
        // Refresh failed, use original token
        config.headers['Authorization'] = `Bearer ${token}`;
      }
    } else {
      config.headers['Authorization'] = `Bearer ${token}`;
    }
  }
  
  return config;
});
```

## Security Considerations

### 1. Token Validation

- Current token is validated (even if expired)
- User must still exist and not be blocked
- Token user ID is verified if provided

### 2. Rate Limiting

- Refresh endpoint is rate limited (10 requests per minute)
- Prevents abuse and brute force attacks
- Uses sliding window algorithm

### 3. Token Expiration

- New tokens have the same expiration as configured (`JWT_EXPIRES_IN`)
- Default: 7 days
- Can be configured via environment variable

### 4. Session Management

- Sessions are managed separately from tokens
- Token refresh doesn't automatically extend sessions
- Sessions expire after 24 hours of inactivity

## Configuration

### Environment Variables

```env
# JWT Configuration
JWT_SECRET=your-secret-key-change-this-in-production
JWT_EXPIRES_IN=7d  # Token expiration (7 days)
```

### Token Expiration Formats

- `7d` = 7 days
- `24h` = 24 hours
- `60m` = 60 minutes
- `3600s` = 3600 seconds

## Best Practices

### 1. Frontend Token Management

- Store token securely (localStorage, sessionStorage, or httpOnly cookie)
- Check expiration before each API call
- Refresh proactively (e.g., within 24 hours of expiration)
- Handle refresh failures gracefully

### 2. Refresh Timing

- **Too Early**: Unnecessary API calls
- **Too Late**: User may be logged out
- **Recommended**: Refresh when token expires within 24 hours

### 3. Error Handling

- If refresh fails, redirect to login
- Show user-friendly error messages
- Log refresh failures for monitoring

### 4. Multiple Tabs/Devices

- Each tab/device has its own token
- Refresh in one tab doesn't affect others
- Consider using shared storage (e.g., BroadcastChannel) for sync

## Testing

### Test Token Refresh

```bash
# 1. Login to get a token
curl -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"identifier":"user@example.com","password":"password"}'

# 2. Use the token to refresh
curl -X POST http://localhost:3001/api/auth/refresh \
  -H "Authorization: Bearer <token-from-step-1>"

# 3. Verify new token works
curl -X GET http://localhost:3001/api/auth/me \
  -H "Authorization: Bearer <new-token-from-step-2>"
```

### Test Rate Limiting

```bash
# Make 11 requests quickly (limit is 10)
for i in {1..11}; do
  curl -X POST http://localhost:3001/api/auth/refresh \
    -H "Authorization: Bearer <token>"
done

# 11th request should return 429
```

## Monitoring

### Logs

The application logs token refresh operations:
- Successful refreshes
- Failed refreshes (invalid token, user not found, etc.)
- Rate limit violations

### Metrics to Track

- Token refresh success rate
- Average time between refreshes
- Refresh failures by reason
- Rate limit hits

## Summary

✅ **Token refresh endpoint** implemented at `/api/auth/refresh`
✅ **Automatic validation** of user status
✅ **Rate limited** to prevent abuse
✅ **Flexible token input** (header or body)
✅ **Frontend integration examples** provided
✅ **Security best practices** documented

Users can now extend their sessions before token expiration, providing a seamless authentication experience!

