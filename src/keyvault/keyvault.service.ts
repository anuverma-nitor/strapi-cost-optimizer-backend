import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SecretClient } from '@azure/keyvault-secrets';
import { DefaultAzureCredential } from '@azure/identity';

@Injectable()
export class KeyVaultService implements OnModuleInit {
  private readonly logger = new Logger(KeyVaultService.name);
  private secretClient: SecretClient | null = null;
  private keyVaultUrl: string | null = null;
  private isKeyVaultEnabled: boolean = false;
  private cache: Map<string, string> = new Map();

  constructor(private configService: ConfigService) { }

  async onModuleInit() {
    // Get Key Vault URL from environment
    this.keyVaultUrl = this.configService.get<string>('AZURE_KEY_VAULT_URL') || null;

    if (this.keyVaultUrl) {
      try {
        this.logger.log(`Initializing Azure Key Vault: ${this.keyVaultUrl}`);

        // Log authentication details for debugging
        const clientId = process.env.AZURE_CLIENT_ID;
        const tenantId = process.env.AZURE_TENANT_ID;

        this.logger.log('--- Azure Authentication Context ---');
        if (clientId) {
          this.logger.log(`AZURE_CLIENT_ID: ${clientId}`);
        } else {
          this.logger.log('AZURE_CLIENT_ID: Not set (will try Managed Identity or CLI)');
        }

        // FIX: Use the correct tenant ID if it doesn't match (copied from debug-kv.ts)
        const correctTenantId = '8c3dad1d-b6bc-4f8b-939b-8263372eced6';
        if (tenantId) {
          // Masking tenant ID for security, but showing enough to verify
          const maskedTenant = tenantId.length > 8 ? `${tenantId.substring(0, 4)}...${tenantId.substring(tenantId.length - 4)}` : '****';
          this.logger.log(`AZURE_TENANT_ID: ${maskedTenant} (Length: ${tenantId.length})`);

          if (tenantId !== correctTenantId) {
            this.logger.warn(`Detected potential Tenant ID mismatch. Current: ${tenantId}, Expected: ${correctTenantId}`);
            this.logger.warn(`Overriding AZURE_TENANT_ID with ${correctTenantId} for this session.`);
            process.env.AZURE_TENANT_ID = correctTenantId;
          }
        } else {
          this.logger.log('AZURE_TENANT_ID: Not set');
          // Also set it if it's missing, just in case
          this.logger.warn(`Setting missing AZURE_TENANT_ID to ${correctTenantId}`);
          process.env.AZURE_TENANT_ID = correctTenantId;
        }
        this.logger.log('------------------------------------');

        // Initialize Azure Key Vault client
        // Simplified: Let DefaultAzureCredential handle the chain automatically
        const credential = new DefaultAzureCredential();
        this.secretClient = new SecretClient(this.keyVaultUrl, credential);

        // Test the connection by attempting to get a test secret (this will trigger authentication)
        // We'll catch any errors and handle them gracefully
        try {
          // Try to get a test secret to validate credentials
          // Using a non-existent secret name just to test authentication
          // This will fail with 404 (not found) if auth works, or 401/403 if auth fails
          // Note: Secret names must be 1-127 char, alphanumeric and dashes only. No underscores.
          await this.secretClient.getSecret('test-connection');

          // If by some miracle this secret exists, we are also good
          this.isKeyVaultEnabled = true;
          this.logger.log(`✓ Azure Key Vault initialized successfully: ${this.keyVaultUrl}`);
        } catch (testError: any) {
          // If we get 401, 403, or credential error, authentication failed
          if (testError.statusCode === 401 || testError.statusCode === 403) {
            throw new Error(`Authentication failed (${testError.statusCode}): ${testError.message}`);
          }

          // 404 (not found) is expected for test secret, means auth worked!
          if (testError.statusCode === 404) {
            this.isKeyVaultEnabled = true;
            console.log("4004", this.isKeyVaultEnabled)
            this.logger.log(`✓ Azure Key Vault initialized successfully: ${this.keyVaultUrl} (Verified via 404 on test secret)`);
            return;
          }

          // Check for credential chain errors
          if (testError.message?.includes('ChainedTokenCredential') ||
            testError.message?.includes('CredentialUnavailableError')) {
            throw new Error(`No valid Azure credentials found: ${testError.message}`);
          }

          // Other errors - log but don't fail completely if we can avoid it, 
          // but usually if we can't even check a secret, KV is unusable.
          this.logger.warn(`Key Vault test returned unexpected error: ${testError.message}`);
          // We'll assume it's broken if we can't verify
          throw testError;
        }
      } catch (authError: any) {
        const errorMessage = authError.message || 'Unknown authentication error';
        this.logger.error(`Azure Key Vault authentication failed: ${errorMessage}`);

        // Provide specific guidance based on error
        if (errorMessage.includes('EnvironmentCredential') && errorMessage.includes('unavailable')) {
          this.logger.warn('Environment credentials not found. Please check AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, AZURE_TENANT_ID');
        }

        this.logger.warn('Falling back to .env file for secrets.');
        this.secretClient = null;
        this.isKeyVaultEnabled = false;
      }
    } else {
      this.logger.log('Azure Key Vault URL not configured. Using .env file for secrets.');
      this.isKeyVaultEnabled = false;
    }
  }

  /**
   * Get a secret value from Azure Key Vault or fallback to .env
   * @param secretName - Name of the secret in Key Vault or environment variable name
   * @returns Secret value or null if not found
   */
  async getSecret(secretName: string): Promise<string | null> {
    // Check cache first
    if (this.cache.has(secretName)) {
      this.logger.debug(`Retrieved secret '${secretName}' from cache`);
      return this.cache.get(secretName) || null;
    }

    console.log("this.isKeyVaultEnabled", this.isKeyVaultEnabled)

    let value: string | null = null;

    // Try to get from Key Vault first
    if (this.isKeyVaultEnabled) {
      try {
        this.logger.debug(`Attempting to retrieve secret '${secretName}' from Azure Key Vault`);
        const secret = await this.secretClient.getSecret(secretName);

        if (secret && secret.value) {
          value = secret.value;
          this.logger.log(`✓ Retrieved secret '${secretName}' from Azure Key Vault`);
          // Cache the value
          this.cache.set(secretName, value);
          return value;
        } else {
          this.logger.warn(`Secret '${secretName}' found in Key Vault but has no value`);
        }
      } catch (error: any) {
        // Key Vault error - log and fallback to .env
        if (error.statusCode === 404) {
          this.logger.warn(`Secret '${secretName}' NOT FOUND in Azure Key Vault (404). Falling back to .env`);
        } else if (error.statusCode === 401 || error.statusCode === 403) {
          this.logger.error(
            `Azure Key Vault authentication error (${error.statusCode}) for secret '${secretName}': ${error.message}`,
          );
          this.logger.warn('Falling back to .env file. Please check your Azure credentials.');
        } else {
          this.logger.error(
            `Failed to retrieve secret '${secretName}' from Azure Key Vault (${error.statusCode || 'unknown'}): ${error.message}`,
          );
        }
      }
    } else {
      if (this.keyVaultUrl) {
        this.logger.debug(`Key Vault is not enabled or client is null, falling back to .env for '${secretName}'`);
      }
    }

    // Fallback to .env file
    value = this.configService.get<string>(secretName) || null;
    if (value) {
      this.logger.debug(`Retrieved secret '${secretName}' from .env file`);
      // Cache the value
      this.cache.set(secretName, value);
    } else {
      this.logger.warn(`Secret '${secretName}' not found in Key Vault or .env file`);
    }

    return value;
  }

  /**
   * Get STRAPI_API_TOKEN_EDITOR from Key Vault or .env
   */
  async getStrapiApiTokenEditor(): Promise<string | null> {
    return this.getSecret('STRAPI-API-TOKEN-EDITOR');
  }

  /**
   * Get STRAPI_API_TOKEN_ADMIN from Key Vault or .env
   */
  async getStrapiApiTokenAdmin(): Promise<string | null> {
    const starpiAdminToken = await this.getSecret('STRAPI-API-TOKEN-ADMIN');
    return starpiAdminToken;

  }

  /**
   * Get STRAPI_API_TOKEN_AUTHOR from Key Vault or .env
   */
  async getStrapiApiTokenAuthor(): Promise<string | null> {
    return await this.getSecret('STRAPI-API-TOKEN-AUTHOR');
  }

  /**
   * Get STRAPI_API_TOKEN_VIEWER from Key Vault or .env
   */
  async getStrapiApiTokenViewer(): Promise<string | null> {
    return await this.getSecret('STRAPI-API-TOKEN-VIEWER');
  }

  /**
   * Clear the cache (useful for testing or when secrets are updated)
   */
  clearCache(): void {
    this.cache.clear();
    this.logger.debug('Key Vault cache cleared');
  }

  /**
   * Check if Key Vault is enabled and available
   */
  isKeyVaultAvailable(): boolean {
    return this.isKeyVaultEnabled;
  }

  /**
   * Get diagnostic information about Key Vault status
   */
  getDiagnostics(): {
    keyVaultUrl: string | null;
    isEnabled: boolean;
    hasClient: boolean;
    cacheSize: number;
    authenticationMethod?: string;
  } {
    const diagnostics: any = {
      keyVaultUrl: this.keyVaultUrl,
      isEnabled: this.isKeyVaultEnabled,
      hasClient: !!this.secretClient,
      cacheSize: this.cache.size,
    };

    // Try to detect authentication method
    if (process.env.AZURE_CLIENT_ID && process.env.AZURE_CLIENT_SECRET) {
      diagnostics.authenticationMethod = 'Service Principal (Environment Variables)';
    } else if (process.env.MSI_ENDPOINT || process.env.IDENTITY_ENDPOINT) {
      diagnostics.authenticationMethod = 'Managed Identity';
    } else {
      diagnostics.authenticationMethod = 'DefaultAzureCredential (trying multiple methods)';
    }

    return diagnostics;
  }
}
