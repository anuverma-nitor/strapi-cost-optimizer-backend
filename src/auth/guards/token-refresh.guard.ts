import { Injectable, ExecutionContext, CanActivate, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

/**
 * Guard that allows requests with tokens that are close to expiration
 * This enables token refresh even when token is near expiration
 */
@Injectable()
export class TokenRefreshGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers['authorization'];

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      // No token provided, but this guard is optional
      // The refresh endpoint can work with token in body too
      return true;
    }

    const token = authHeader.substring(7);

    try {
      // Try to verify token (allow expired tokens for refresh)
      const payload = this.jwtService.verify(token, { ignoreExpiration: true });
      
      // Attach decoded payload to request for use in controller
      request.user = {
        userId: payload.sub,
        email: payload.email,
        username: payload.username,
        role: payload.role,
      };

      return true;
    } catch (error) {
      // Token is invalid, but don't block - let the refresh endpoint handle it
      return true;
    }
  }
}

