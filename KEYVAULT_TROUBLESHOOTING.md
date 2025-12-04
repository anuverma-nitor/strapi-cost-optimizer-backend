# Azure Key Vault Troubleshooting Guide

## Issue: `secretClient` is null even though vault URL is correct

### Root Cause

The `DefaultAzureCredential` doesn't throw errors during construction - it only fails when you try to use it. The authentication might be failing silently.

### Solution

I've updated the code to:
1. **Test authentication** during initialization by attempting a test call
2. **Better error logging** to show exactly what's failing
3. **Clearer error messages** with setup instructions

## Setup Requirements

### 1. Azure Key Vault URL Format

Make sure your `AZURE_KEY_VAULT_URL` is in the correct format:
```
https://<your-vault-name>.vault.azure.net/
```

Example:
```
AZURE_KEY_VAULT_URL=https://my-keyvault.vault.azure.net/
```

### 2. Authentication Methods

`DefaultAzureCredential` tries these methods in order:

#### Option A: Service Principal (Recommended for local development)

Set these environment variables:
```env
AZURE_CLIENT_ID=your-client-id
AZURE_CLIENT_SECRET=your-client-secret
AZURE_TENANT_ID=your-tenant-id
```

**To create a Service Principal:**
```bash
az ad sp create-for-rbac --name "keyvault-reader" --role "Key Vault Secrets User" --scopes /subscriptions/{subscription-id}/resourceGroups/{resource-group}/providers/Microsoft.KeyVault/vaults/{vault-name}
```

#### Option B: Azure CLI (Easiest for local development)

```bash
az login
```

This will authenticate using your Azure account.

#### Option C: Managed Identity (For Azure deployments)

No configuration needed! When running on Azure App Service, VM, or Container Instances with Managed Identity enabled, it will automatically authenticate.

### 3. Key Vault Access Permissions

Make sure your authentication method has the **"Key Vault Secrets User"** role:

```bash
# For Service Principal
az role assignment create \
  --role "Key Vault Secrets User" \
  --assignee <client-id> \
  --scope /subscriptions/{subscription-id}/resourceGroups/{resource-group}/providers/Microsoft.KeyVault/vaults/{vault-name}

# For your user account (if using az login)
az role assignment create \
  --role "Key Vault Secrets User" \
  --assignee <your-email> \
  --scope /subscriptions/{subscription-id}/resourceGroups/{resource-group}/providers/Microsoft.KeyVault/vaults/{vault-name}
```

### 4. Secret Names in Key Vault

The code looks for secrets with these **exact names** (with hyphens):

- `STRAPI-API-TOKEN-ADMIN`
- `STRAPI-API-TOKEN-EDITOR`
- `STRAPI-API-TOKEN-AUTHOR`
- `STRAPI-API-TOKEN-VIEWER`

**Important:** Secret names in Azure Key Vault are case-insensitive, but must match exactly (hyphens vs underscores).

## Testing

### Check if authentication works:

1. **Test with Azure CLI:**
   ```bash
   az login
   az keyvault secret show --vault-name <your-vault-name> --name STRAPI-API-TOKEN-ADMIN
   ```

2. **Check application logs:**
   Look for these log messages:
   - `✓ Azure Key Vault initialized successfully` - Success!
   - `Azure Key Vault authentication failed` - Check credentials
   - `Azure Key Vault URL not configured` - Set `AZURE_KEY_VAULT_URL`

3. **Use diagnostic endpoint** (if you add one):
   The service now has a `getDiagnostics()` method that shows:
   - Key Vault URL
   - Whether it's enabled
   - Authentication method detected
   - Cache status

## Common Issues

### Issue 1: "secretClient is null"

**Cause:** Authentication failed during initialization

**Solution:**
- Check logs for authentication errors
- Verify `az login` or Service Principal credentials
- Ensure you have "Key Vault Secrets User" role

### Issue 2: "Secret not found (404)"

**Cause:** Secret name doesn't exist in Key Vault

**Solution:**
- Verify secret names match exactly (with hyphens)
- Check secret exists: `az keyvault secret list --vault-name <vault-name>`

### Issue 3: "Authentication failed (401/403)"

**Cause:** No permissions or wrong credentials

**Solution:**
- Assign "Key Vault Secrets User" role
- Verify Service Principal credentials (if using)
- Try `az login` to refresh credentials

### Issue 4: Works locally but not in Azure

**Cause:** Managed Identity not enabled

**Solution:**
- Enable Managed Identity on your Azure resource
- Assign "Key Vault Secrets User" role to the Managed Identity

## Debugging Steps

1. **Check environment variables:**
   ```bash
   echo $AZURE_KEY_VAULT_URL
   echo $AZURE_CLIENT_ID
   ```

2. **Test Azure CLI authentication:**
   ```bash
   az account show
   az keyvault list
   ```

3. **Test Key Vault access:**
   ```bash
   az keyvault secret show --vault-name <vault-name> --name STRAPI-API-TOKEN-ADMIN
   ```

4. **Check application logs:**
   - Look for initialization messages
   - Check for authentication errors
   - Verify fallback to .env is working

## Fallback Behavior

If Key Vault fails, the service automatically falls back to `.env` file:
- No errors thrown (graceful degradation)
- Logs will indicate fallback
- Application continues to work with .env values

This ensures your application works even if Key Vault is unavailable.

