import { Injectable, UnauthorizedException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { User } from './entities/user.entity';
import { SessionService } from './services/session.service';
import { AzureClientPrincipal } from './strategies/azure-easy-auth.strategy';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private jwtService: JwtService,
    private sessionService: SessionService,
  ) { }

  async register(registerDto: RegisterDto) {
    // Check if user already exists
    const existingUser = await this.usersRepository.findOne({
      where: [
        { email: registerDto.email },
        { username: registerDto.username },
      ],
    });

    if (existingUser) {
      throw new ConflictException('User already exists with this email or username');
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(registerDto.password, 10);

    // Create user
    const user = this.usersRepository.create({
      username: registerDto.username,
      email: registerDto.email,
      password: hashedPassword,
      firstname: registerDto.firstname || null,
      lastname: registerDto.lastname || null,
      role: registerDto.role || 'viewer', // Default to viewer if not provided (using enum value)
      blocked: false,
      confirmed: true,
    });

    // Save user to database
    const savedUser = await this.usersRepository.save(user);

    // Generate token with role
    const payload = {
      sub: savedUser.id,
      email: savedUser.email,
      username: savedUser.username,
      role: savedUser.role,
    };
    const jwt = this.jwtService.sign(payload);

    // Remove password from response
    const { password, ...userWithoutPassword } = savedUser;

    // Create session
    const sessionId = this.sessionService.createSession({
      userId: savedUser.id,
      email: savedUser.email,
      username: savedUser.username,
      role: savedUser.role,
      authType: 'jwt',
    });

    return {
      jwt,
      user: userWithoutPassword,
      sessionId,
    };
  }

  async login(loginDto: LoginDto, msClientHeaders: string) {
    const decoded = Buffer.from(msClientHeaders, 'base64').toString('utf-8');
    const clientPrincipal: AzureClientPrincipal = JSON.parse(decoded);
    console.log("clientPrincipal", clientPrincipal);
    const email = clientPrincipal.claims?.find((c) => c.typ === 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress')?.val;
    // Find user by email or username
    const user = await this.usersRepository.findOne({
      where: [
        { email: email }
      ],
    });

    console.log("userSSSSSS", user);

    if (!user) {
      throw new UnauthorizedException('Invalid User Email');
    }



    // Generate token with role
    const payload = {
      sub: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
    };
    const jwt = this.jwtService.sign(payload);

    // Remove password from response
    const { password, ...userWithoutPassword } = user;

    // Create session
    const sessionId = this.sessionService.createSession({
      userId: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
      authType: 'jwt',
    });

    return {
      token: jwt,
      user: userWithoutPassword,
      sessionId,
    };
  }

  async loginV2(loginDto: LoginDto) {
    // Find user by email or username
    const user = await this.usersRepository.findOne({
      where: [
        { email: loginDto.identifier },
        { username: loginDto.identifier },
      ],
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(loginDto.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Check if user is blocked
    if (user.blocked) {
      throw new UnauthorizedException('Account is blocked');
    }

    // Generate token with role
    const payload = {
      sub: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
    };
    const jwt = this.jwtService.sign(payload);

    // Remove password from response
    const { password, ...userWithoutPassword } = user;

    // Create session
    const sessionId = this.sessionService.createSession({
      userId: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
      authType: 'jwt',
    });

    return {
      jwt,
      user: userWithoutPassword,
      sessionId,
    };
  }

  async getCurrentUser(userId: string) {
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const { password, ...userWithoutPassword } = user;
    return { user: userWithoutPassword };
  }

  async getAllUsers() {
    const users = await this.usersRepository.find();
    return users.map(({ password, ...user }) => user);
  }

  async logout(userId: string): Promise<{ message: string; sessionsDestroyed: number }> {
    const sessionsDestroyed = this.sessionService.destroyUserSessions(userId);
    return {
      message: 'Logged out successfully',
      sessionsDestroyed,
    };
  }

  async getSessionStats() {
    return this.sessionService.getSessionStats();
  }

  /**
   * Refresh JWT token before expiration
   * Validates the current token and issues a new one with extended expiration
   */
  async refreshToken(currentToken: string, userId?: string): Promise<{ jwt: string; expiresAt: number }> {
    try {
      // Verify the current token (allow expired tokens for refresh)
      let payload: any;
      try {
        payload = this.jwtService.verify(currentToken, { ignoreExpiration: true });
      } catch (error) {
        throw new UnauthorizedException('Invalid token');
      }

      // If userId is provided, verify it matches the token
      if (userId && payload.sub !== userId) {
        throw new UnauthorizedException('Token user mismatch');
      }

      // Get user from database to ensure they still exist and are not blocked
      const user = await this.usersRepository.findOne({
        where: { id: payload.sub },
      });

      if (!user) {
        throw new UnauthorizedException('User not found');
      }

      if (user.blocked) {
        throw new UnauthorizedException('Account is blocked');
      }

      // Generate new token with updated expiration
      const newPayload = {
        sub: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
      };
      const newJwt = this.jwtService.sign(newPayload);

      // Calculate expiration time
      const expiresIn = this.jwtService.decode(newJwt)['exp'] * 1000; // Convert to milliseconds
      const expiresAt = expiresIn;

      // Optionally extend session if sessionId is available
      // This would require passing sessionId, which we can do via request context

      return {
        jwt: newJwt,
        expiresAt,
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Failed to refresh token');
    }
  }

  /**
   * Check if token is close to expiration (within threshold)
   */
  isTokenNearExpiration(token: string, thresholdMs: number = 24 * 60 * 60 * 1000): boolean {
    try {
      const decoded = this.jwtService.decode(token) as any;
      if (!decoded || !decoded.exp) {
        return true; // If can't decode, consider it expired
      }

      const expirationTime = decoded.exp * 1000; // Convert to milliseconds
      const now = Date.now();
      const timeUntilExpiration = expirationTime - now;

      return timeUntilExpiration < thresholdMs && timeUntilExpiration > 0;
    } catch (error) {
      return true; // If error, consider it expired
    }
  }
}