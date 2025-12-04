import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import * as fs from 'fs';
import * as path from 'path';

async function main() {
    console.log('--- Azure Key Vault Debug Script ---');

    // Load .env
    const envPath = path.resolve(__dirname, '.env');
    if (fs.existsSync(envPath)) {
        console.log(`Loading .env from ${envPath}`);
        const envConfig = fs.readFileSync(envPath, 'utf8');
        const lines = envConfig.split(/\r?\n/);
        console.log(`Found ${lines.length} lines in .env`);

        lines.forEach((line, index) => {
            const trimmedLine = line.trim();
            if (!trimmedLine || trimmedLine.startsWith('#')) return;

            const match = trimmedLine.match(/^\s*([\w.-]+)\s*=\s*(.*)?$/);
            if (match) {
                const key = match[1].trim();
                let value = match[2] ? match[2].trim() : '';

                // Remove quotes if present
                if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
                    value = value.slice(1, -1);
                }

                // Don't overwrite existing env vars
                if (!process.env[key]) {
                    process.env[key] = value;
                }
            }
        });
    } else {
        console.warn('Warning: .env file not found');
    }

    const vaultUrl = process.env.AZURE_KEY_VAULT_URL;
    if (!vaultUrl) {
        console.error('Error: AZURE_KEY_VAULT_URL is not set');
        return;
    }

    console.log(`Vault URL: ${vaultUrl}`);
    console.log(`Authentication Method Check:`);
    console.log(`- AZURE_CLIENT_ID: ${process.env.AZURE_CLIENT_ID ? 'Set' : 'Not Set'}`);
    console.log(`- AZURE_CLIENT_SECRET: ${process.env.AZURE_CLIENT_SECRET ? 'Set' : 'Not Set'}`);
    console.log(`- AZURE_TENANT_ID: ${process.env.AZURE_TENANT_ID ? 'Set' : 'Not Set'}`);

    // FIX: Use the correct tenant ID found in the error message
    const correctTenantId = '8c3dad1d-b6bc-4f8b-939b-8263372eced6';
    if (process.env.AZURE_TENANT_ID !== correctTenantId) {
        console.log(`\n[Auto-Fix] Overriding incorrect Tenant ID '${process.env.AZURE_TENANT_ID}' with '${correctTenantId}'`);
        process.env.AZURE_TENANT_ID = correctTenantId;
    }

    try {
        console.log('\nInitializing DefaultAzureCredential...');
        const credential = new DefaultAzureCredential();
        const client = new SecretClient(vaultUrl, credential);

        console.log('\nAttempting to list secrets (checking "List" permission)...');
        const secrets = [];
        try {
            for await (const secretProperties of client.listPropertiesOfSecrets()) {
                secrets.push(secretProperties.name);
            }
            console.log(`Success! Found ${secrets.length} secrets:`);
            secrets.forEach(s => console.log(` - ${s}`));
        } catch (listError: any) {
            console.error(`Failed to list secrets:`);
            console.error(`Status Code: ${listError.statusCode}`);
            console.error(`Message: ${listError.message}`);
            if (listError.statusCode === 403) {
                console.error('HINT: The identity lacks the "List" permission.');
            }
        }

        const secretName = 'STRAPI-API-TOKEN-ADMIN';
        console.log(`\nAttempting to get specific secret: ${secretName} (checking "Get" permission)...`);
        try {
            const secret = await client.getSecret(secretName);
            console.log(`Success! Secret value length: ${secret.value?.length}`);
            console.log(`Secret value starts with: ${secret.value?.substring(0, 5)}...`);
        } catch (getError: any) {
            console.error(`Failed to get secret '${secretName}':`);
            console.error(`Status Code: ${getError.statusCode}`);
            console.error(`Message: ${getError.message}`);

            if (getError.statusCode === 404) {
                console.error('HINT: Secret not found. Check the name exactly (case-sensitive, hyphens vs underscores).');
            } else if (getError.statusCode === 403) {
                console.error('HINT: The identity lacks the "Get" permission (Key Vault Secrets User).');
            }
        }

    } catch (error: any) {
        console.error('\nFatal Error during initialization:');
        console.error(error.message);
    }
}

main().catch(console.error);
