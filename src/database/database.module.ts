import { Module, OnModuleInit, Logger } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { ContentAuditLog } from '../content/entities/content-audit-log.entity';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get('DB_HOST') || 'nestcostopt-db.postgres.database.azure.com',
        port: configService.get<number>('DB_PORT') || 5432,
        username: configService.get('DB_USERNAME') || 'costoptadmin',
        password: configService.get('DB_PASSWORD') || 'C@stoptadmin',
        database: configService.get('DB_NAME') || 'costopt_db',
        entities: [User, ContentAuditLog],
        synchronize: configService.get('NODE_ENV') !== 'production', // Auto-create tables in dev
        logging: configService.get('NODE_ENV') === 'development',
        ssl: false
      }),
      inject: [ConfigService],
    }),
    TypeOrmModule.forFeature([User, ContentAuditLog]),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule implements OnModuleInit {
  private readonly logger = new Logger(DatabaseModule.name);

  constructor(private dataSource: DataSource) { }

  onModuleInit() {
    if (this.dataSource.isInitialized) {
      const options = this.dataSource.options as any;
      this.logger.log(`✓ Database connected successfully to host: ${options.host}`);
    } else {
      this.logger.error('Database connection failed or not initialized');
    }
  }
}
