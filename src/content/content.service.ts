import { Injectable, NotFoundException, BadRequestException, HttpException, HttpStatus, Logger, ForbiddenException } from '@nestjs/common';
import { ProxyUserService } from '../proxy/proxy-user.service';
import { CreateContentTypeDto } from './dto/create-content-type.dto';

interface PermissionData {
  id: number;
  action: string;
  subject: string | null;
  properties: {
    fields?: string[];
  };
  conditions: string[];
}

interface ContentTypeData {
  id: string;
  name: string;
  singularName: string;
  pluralName: string | null;
  displayName: string;
  description: string;
  attributes: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class ContentService {
  private readonly logger = new Logger(ContentService.name);
  private contentTypesCache: Map<string, { singularName: string; pluralName: string }> = new Map();

  constructor(
    private proxyUserService: ProxyUserService,
  ) { }

  /**
   * Filter content types based on admin permissions
   * Only keeps content types that have a matching subject in permissions
   * and filters attributes to only include allowed fields from properties.fields
   */
  private filterContentTypesByPermissions(
    contentTypes: ContentTypeData[],
    permissionResponse: { data: PermissionData[] }
  ): ContentTypeData[] {
    // Build a map of subject -> { allowedFields, fieldActions }
    const subjectMap = new Map<string, {
      allowedFields: Set<string>,
      fieldActions: Map<string, Set<string>>
    }>();

    permissionResponse.data.forEach((permission) => {
      if (permission.subject) {
        if (!subjectMap.has(permission.subject)) {
          subjectMap.set(permission.subject, {
            allowedFields: new Set(),
            fieldActions: new Map()
          });
        }

        const subjectData = subjectMap.get(permission.subject)!;

        // Determine action type
        let actionType = '';
        if (permission.action.includes('.read')) actionType = 'isRead';
        else if (permission.action.includes('.create')) actionType = 'isCreate';
        else if (permission.action.includes('.update')) actionType = 'isUpdate';
        else if (permission.action.includes('.delete')) actionType = 'isDelete';
        else if (permission.action.includes('.publish')) actionType = 'isPublish';

        if (permission.properties?.fields?.length) {
          permission.properties.fields.forEach((field) => {
            subjectData.allowedFields.add(field);

            if (actionType) {
              if (!subjectData.fieldActions.has(field)) {
                subjectData.fieldActions.set(field, new Set());
              }
              subjectData.fieldActions.get(field)!.add(actionType);
            }
          });
        }
      }
    });

    this.logger.log(`Permission map built with ${subjectMap.size} subjects`);

    // Filter and transform content types
    return contentTypes
      .filter((ct) => subjectMap.has(ct.id))
      .map((ct) => {
        const subjectData = subjectMap.get(ct.id)!;
        const filteredAttributes: Record<string, any> = {};

        // Only include attributes that are in the allowed fields and add flags
        Object.entries(ct.attributes).forEach(([fieldName, fieldConfig]) => {
          if (subjectData.allowedFields.has(fieldName)) {
            const actions = subjectData.fieldActions.get(fieldName) || new Set();

            filteredAttributes[fieldName] = {
              ...fieldConfig,
              isRead: actions.has('isRead'),
              isCreate: actions.has('isCreate'),
              isUpdate: actions.has('isUpdate'),
              isDelete: actions.has('isDelete'),
              isPublish: actions.has('isPublish'),
            };
          }
        });

        this.logger.log(`Filtered ${ct.id}: ${Object.keys(ct.attributes).length} -> ${Object.keys(filteredAttributes).length} attributes`);

        return {
          ...ct,
          attributes: filteredAttributes,
        };
      });
  }

  /**
   * Check if a user role has specific permission for a content type action
   * @param userRole The user's role (e.g., 'viewer', 'author')
   * @param contentType The content type plural name (e.g., 'categories')
   * @param action The action to check (create, update, delete, publish)
   */
  async checkContentTypePermission(userRole: string, contentType: string, action: string): Promise<boolean> {
    try {
      // 1. Get User's Strapi Role ID
      const strapiRoles = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        '/admin/roles',
        undefined,
        userRole
      );

      const userRoleName = userRole.charAt(0).toUpperCase() + userRole.slice(1);
      const userStrapiRoleId = strapiRoles.data.find((role: any) => role.name === userRoleName)?.id;

      if (!userStrapiRoleId) {
        this.logger.warn(`Could not find Strapi role ID for role '${userRole}'`);
        return false;
      }

      // 2. Fetch Permissions for this Role
      const permissionsResponse = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        `/admin/roles/${userStrapiRoleId}/permissions`,
        undefined,
        userRole
      );

      // 3. Find the Content Type Subject (api::singularName.singularName)
      // We need to resolve the plural name (e.g. 'categories') to the UID (e.g. 'api::category.category')
      const contentTypes = await this.getContentTypes(userRole);
      const targetType = contentTypes.find(ct => ct.pluralName === contentType || ct.name === contentType);

      if (!targetType) {
        this.logger.warn(`Content type '${contentType}' not found when checking permissions`);
        return false;
      }

      const subject = targetType.id;

      // 4. Check if permission exists for this subject and action
      // Strapi actions are like: 'plugin::content-manager.explorer.create', '...read', etc.
      // We check if ANY permission matches the subject and the action suffix
      const hasPermission = permissionsResponse.data.some((p: PermissionData) => {
        return p.subject === subject && p.action.includes(`.${action}`);
      });

      this.logger.log(`Permission Check: Role=${userRole}, Subject=${subject}, Action=${action} -> ${hasPermission}`);

      return hasPermission;

    } catch (error) {
      this.logger.error(`Error checking permissions for ${contentType}: ${error.message}`);
      return false; // Fail safe
    }
  }

  /**
   * Extract error message and status code from Strapi error response
   * Preserves original Strapi error messages and status codes
   */
  private extractStrapiError(error: any): { message: string; statusCode: number } {
    if (error.response) {
      const statusCode = error.response.status || HttpStatus.INTERNAL_SERVER_ERROR;
      const errorData = error.response.data;

      // Try to extract error message from various Strapi error formats
      let message = 'An error occurred while processing your request';

      if (errorData?.error?.message) {
        message = errorData.error.message;
      } else if (errorData?.message) {
        message = errorData.message;
      } else if (errorData?.error) {
        message = typeof errorData.error === 'string' ? errorData.error : JSON.stringify(errorData.error);
      } else if (errorData?.data?.error?.message) {
        message = errorData.data.error.message;
      } else if (errorData?.data?.message) {
        message = errorData.data.message;
      } else if (typeof errorData === 'string') {
        message = errorData;
      } else if (error.response.statusText) {
        message = error.response.statusText;
      }

      return { message, statusCode };
    } else if (error.message) {
      return { message: error.message, statusCode: HttpStatus.INTERNAL_SERVER_ERROR };
    } else {
      return { message: 'An unexpected error occurred', statusCode: HttpStatus.INTERNAL_SERVER_ERROR };
    }
  }

  /**
   * Wrap Strapi errors in HttpException to preserve status codes and messages
   */
  private handleStrapiError(error: any, context?: string): never {
    const { message, statusCode } = this.extractStrapiError(error);
    const errorMessage = context ? `${context}: ${message}` : message;
    throw new HttpException(errorMessage, statusCode);
  }

  /**
   * Get plural name for a content type
   * Looks up content type by name, singularName, or pluralName and returns the pluralName from Strapi's schema
   * Never adds 's' - only uses Strapi's pluralName
   */
  private async getPluralName(contentTypeParam: string, userRole: string): Promise<string> {
    const paramLower = contentTypeParam.toLowerCase();

    // Check cache first
    const cached = this.contentTypesCache.get(paramLower);
    if (cached && cached.pluralName) {
      return cached.pluralName;
    }

    try {
      // Fetch all content types to find the matching one
      const contentTypes = await this.getContentTypes(userRole);

      // Try to find match by name, singularName, or pluralName
      const matched = contentTypes.find((ct: any) => {
        return ct.name?.toLowerCase() === paramLower ||
          ct.singularName?.toLowerCase() === paramLower ||
          ct.pluralName?.toLowerCase() === paramLower;
      });

      if (matched) {
        const singular = matched.singularName || matched.name;
        const plural = matched.pluralName;

        // If pluralName is missing, throw error - we should never add 's' as fallback
        if (!plural) {
          throw new Error(`Content type '${singular}' is missing pluralName in Strapi schema. Please configure pluralName in Strapi content type builder.`);
        }

        // Cache by all possible keys for future lookups
        if (singular) {
          this.contentTypesCache.set(singular.toLowerCase(), { singularName: singular, pluralName: plural });
        }
        if (plural) {
          this.contentTypesCache.set(plural.toLowerCase(), { singularName: singular, pluralName: plural });
        }
        if (matched.name) {
          this.contentTypesCache.set(matched.name.toLowerCase(), { singularName: singular, pluralName: plural });
        }

        return plural;
      }
    } catch (error) {
      this.logger.warn(`Failed to get plural name for ${contentTypeParam}: ${error}`);
    }

    // No fallback - if pluralName is not found, throw error
    // This ensures we never add 's' incorrectly
    throw new Error(`Content type '${contentTypeParam}' not found in Strapi. Please ensure the content type exists and has a pluralName configured.`);
  }

  async getContentTypes(userRole: string): Promise<any[]> {
    try {
      // Directly call Strapi - throw error if fails
      // Use /api/* endpoint first (works with API tokens from Settings → API Tokens)
      // If it fails, throw error (no fallback)
      const response = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        '/api/content-type-builder/content-types',
        undefined,
        userRole,
      );

      const strapiRoles = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        '/admin/roles',
        undefined,
        userRole,
      );

      const userRoleName = userRole.charAt(0).toUpperCase() + userRole.slice(1);
      const userStrapiRoleId = strapiRoles.data.find((role: any) => role.name === userRoleName)?.id || 5;

      const adminPermissionResponse = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        `/admin/roles/${userStrapiRoleId}/permissions`,
        undefined,
        userRole,
      );
      // Transform Strapi response to our format
      // Strapi 5.x content-type-builder returns data in different format
      // Response might be: { data: [...] } or direct array
      let contentTypesArray = [];
      if (Array.isArray(response?.data)) {
        contentTypesArray = response.data;
      } else if (response?.data?.data && Array.isArray(response.data.data)) {
        contentTypesArray = response.data.data;
      } else if (Array.isArray(response)) {
        contentTypesArray = response;
      } else {
        this.logger.warn('Unexpected response format from Strapi content-type-builder:', JSON.stringify(response).substring(0, 200));
        return [];
      }

      // Filter content types:
      // 1. Include both collectionType and singleType
      // 2. Only visible !== false (exclude hidden content types like plugin::upload.file)
      // This filters out plugin types and system types that have visible: false
      const filteredContentTypes = contentTypesArray.filter((strapiType: any) => {
        const schema = strapiType.schema || strapiType;
        const kind = schema?.kind || strapiType.kind;
        const visible = schema?.visible !== undefined ? schema.visible : true; // Default to true if not set

        // Include both collectionType and singleType, but exclude hidden ones (visible !== false)
        // This excludes plugin types like plugin::upload.file which have visible: false
        return (kind === 'collectionType' || kind === 'singleType') && visible !== false;
      });
      try {
        const mappedContentTypes = filteredContentTypes.map((strapiType: any, index: number) => {
          try {
            // Handle different response formats from content-type-builder
            const schema = strapiType?.schema || strapiType;
            const uid = strapiType?.uid || schema?.uid || strapiType?.apiID;
            const apiID = strapiType?.apiID || schema?.apiID;

            // Extract apiID from uid if not directly available
            let finalApiID = apiID;
            if (!finalApiID && uid && typeof uid === 'string') {
              // Handle formats like: "api::article.article" or "plugin::upload.file"
              const uidParts = uid.split('::');
              if (uidParts.length > 1) {
                const afterDoubleColon = uidParts[1];
                const dotIndex = afterDoubleColon.indexOf('.');
                finalApiID = dotIndex > 0 ? afterDoubleColon.substring(0, dotIndex) : afterDoubleColon;
              } else {
                finalApiID = uid;
              }
            }

            if (!finalApiID) {
              this.logger.warn(`No apiID found for content type at index ${index}`, { uid, apiID, strapiType });
              finalApiID = 'unknown';
            }

            const info = schema?.info || strapiType?.info || {};
            const attributes = schema?.attributes || strapiType?.attributes || {};

            // Extract singularName and pluralName from schema
            // IMPORTANT: Never add 's' as fallback - only use Strapi's schema values
            const singularName = info?.singularName || schema?.singularName || finalApiID;
            const pluralName = info?.pluralName || schema?.pluralName;

            // If pluralName is missing, log warning but don't add 's' - this should not happen in properly configured Strapi
            if (!pluralName) {
              this.logger.warn(`Content type ${finalApiID} is missing pluralName in Strapi schema. This may cause API endpoint issues.`);
            }

            const result = {
              id: uid || finalApiID,
              name: finalApiID, // Keep apiID as name for backward compatibility
              singularName: singularName,
              pluralName: pluralName || null, // No fallback - must come from Strapi schema
              displayName: schema?.displayName || info?.displayName || finalApiID || 'Unknown',
              description: info?.description || schema?.description || '',
              attributes: attributes || {},
              createdAt: strapiType?.createdAt || new Date().toISOString(),
              updatedAt: strapiType?.updatedAt || new Date().toISOString(),
            };

            console.log(`Mapped content type ${index} result:`);
            return result;
          } catch (mapError: any) {
            this.logger.error(`Error mapping content type at index ${index}:`, {
              error: mapError.message,
              stack: mapError.stack,
              strapiType: JSON.stringify(strapiType).substring(0, 500),
            });
            throw new Error(`Failed to map content type at index ${index}: ${mapError.message}`);
          }
        });

        console.log('Successfully mapped all content types:', mappedContentTypes.length);

        // Filter content types based on user permissions
        const filteredByPermissions = this.filterContentTypesByPermissions(
          mappedContentTypes,
          adminPermissionResponse
        );

        console.log('Filtered content types by permissions:', filteredByPermissions.length);

        return filteredByPermissions;
      } catch (error: any) {
        // If it's already an HttpException, re-throw it
        if (error instanceof HttpException) {
          throw error;
        }
        this.logger.error('Error in getContentTypes mapping:', {
          error: error.message,
          stack: error.stack,
          filteredCount: filteredContentTypes.length,
        });
        // Check if it's a Strapi error
        if (error.response) {
          this.handleStrapiError(error, 'Failed to get content types');
        } else {
          throw new Error(`Failed to process content types: ${error.message}`);
        }
      }
    } catch (error: any) {
      // If it's already an HttpException, re-throw it
      if (error instanceof HttpException) {
        throw error;
      }
      // Check if it's a Strapi error from the initial API call
      if (error.response) {
        this.handleStrapiError(error, 'Failed to get content types from Strapi');
      } else {
        throw error;
      }
    }
  }

  /**
   * Filter a single content type's attributes based on admin permissions
   */
  private filterSingleContentTypeByPermissions(
    contentType: ContentTypeData,
    permissionResponse: { data: PermissionData[] }
  ): ContentTypeData | null {
    // Collect all allowed fields for this content type from permissions
    const fieldActions = new Map<string, Set<string>>();
    const allAllowedFields = new Set<string>();

    permissionResponse.data.forEach((permission) => {
      // Check if permission is for this content type
      if (permission.subject === contentType.id) {
        // Determine action type
        let actionType = '';
        if (permission.action.includes('.read')) actionType = 'isRead';
        else if (permission.action.includes('.create')) actionType = 'isCreate';
        else if (permission.action.includes('.update')) actionType = 'isUpdate';
        else if (permission.action.includes('.delete')) actionType = 'isDelete';
        else if (permission.action.includes('.publish')) actionType = 'isPublish';

        // If it's a relevant action and has fields definition
        if (actionType && permission.properties?.fields?.length) {
          permission.properties.fields.forEach((field) => {
            allAllowedFields.add(field);

            if (!fieldActions.has(field)) {
              fieldActions.set(field, new Set());
            }
            fieldActions.get(field)?.add(actionType);
          });
        }
      }
    });

    // If no permissions found for this content type, return null
    if (allAllowedFields.size === 0) {
      this.logger.warn(`No permissions found for content type ${contentType.id}`);
      return null;
    }

    // Filter attributes to only include allowed fields and add permission flags
    const filteredAttributes: Record<string, any> = {};
    Object.entries(contentType.attributes).forEach(([fieldName, fieldConfig]) => {
      if (allAllowedFields.has(fieldName)) {
        const actions = fieldActions.get(fieldName) || new Set();

        filteredAttributes[fieldName] = {
          ...fieldConfig,
          isRead: actions.has('isRead'),
          isCreate: actions.has('isCreate'),
          isUpdate: actions.has('isUpdate'),
          isDelete: actions.has('isDelete'),
          isPublish: actions.has('isPublish'),
        };
      }
    });

    return {
      ...contentType,
      attributes: filteredAttributes,
    };
  }

  async getContentType(slug: string, userRole: string): Promise<any> {
    // Content-Type Builder API doesn't support getting a single content type by name
    // We need to get all content types and filter by slug/name
    try {
      const response = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        '/api/content-type-builder/content-types',
        undefined,
        userRole,
      );

      // Get user's Strapi role ID for permission filtering
      const strapiRoles = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        '/admin/roles',
        undefined,
        userRole,
      );

      const userRoleName = userRole.charAt(0).toUpperCase() + userRole.slice(1);
      const userStrapiRoleId = strapiRoles.data.find((role: any) => role.name === userRoleName)?.id || 5;

      const adminPermissionResponse = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        `/admin/roles/${userStrapiRoleId}/permissions`,
        undefined,
        userRole,
      );

      console.log('getContentType response..........................', response);
      // Handle different response formats
      let contentTypesArray = [];
      if (Array.isArray(response?.data)) {
        contentTypesArray = response.data;
      } else if (response?.data?.data && Array.isArray(response.data.data)) {
        contentTypesArray = response.data.data;
      } else if (Array.isArray(response)) {
        contentTypesArray = response;
      }

      const filteredContentTypes = contentTypesArray.filter((strapiType: any) => {
        const schema = strapiType.schema || strapiType;
        const kind = schema?.kind || strapiType.kind;
        const visible = schema?.visible !== undefined ? schema.visible : true; // Default to true if not set

        // Include both collectionType and singleType, but exclude hidden ones (visible !== false)
        // This excludes plugin types like plugin::upload.file which have visible: false
        return (kind === 'collectionType' || kind === 'singleType') && visible !== false;
      });
      // Find the content type by slug/name
      // Try matching by apiID, singularName, or pluralName
      console.log('filteredContentTypes..........................', filteredContentTypes, 'slug..........................', slug);
      const contentType = filteredContentTypes.find((type: any) => {
        return type.schema.pluralName === slug;
      });

      if (!contentType) {
        throw new NotFoundException(`Content type '${slug}' not found`);
      }

      // Extract the schema if it exists, otherwise use the contentType directly
      const strapiType = contentType.schema || contentType;

      const info = strapiType.info || contentType.info || {};
      const singularName = info?.singularName || strapiType.singularName || contentType.apiID || strapiType.apiID;
      const pluralName = info?.pluralName || strapiType.pluralName || `${contentType.apiID || strapiType.apiID}s`;

      const mappedContentType: ContentTypeData = {
        id: contentType.uid || strapiType.uid || strapiType.apiID,
        name: contentType.apiID || strapiType.apiID,
        singularName: singularName,
        pluralName: pluralName,
        displayName: strapiType.info?.displayName || contentType.info?.displayName || strapiType.apiID,
        description: strapiType.info?.description || contentType.info?.description || '',
        attributes: strapiType.attributes || contentType.attributes || {},
        createdAt: strapiType.createdAt || contentType.createdAt || new Date().toISOString(),
        updatedAt: strapiType.updatedAt || contentType.updatedAt || new Date().toISOString(),
      };

      // Filter attributes based on user permissions
      const filteredResult = this.filterSingleContentTypeByPermissions(
        mappedContentType,
        adminPermissionResponse
      );
      console.log("ANNNNAAAA", filteredResult)
      if (!filteredResult) {
        throw new ForbiddenException(`You don't have permission to access content type '${slug}'`);
      }

      console.log('Filtered single content type:', JSON.stringify(filteredResult, null, 2));

      return filteredResult;
    } catch (error: any) {
      // If it's already an HttpException, re-throw it
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error(`Error getting content type '${slug}':`, error.message);
      // Check if it's a Strapi error
      if (error.response) {
        this.handleStrapiError(error, `Failed to get content type '${slug}'`);
      } else {
        throw new NotFoundException(`Content type '${slug}' not found: ${error.message}`);
      }
    }
  }

  async createContentType(createDto: CreateContentTypeDto, userRole: string): Promise<any> {
    // Only admin can create content types in Strapi
    if (userRole !== 'admin') {
      throw new BadRequestException('Only admin role can create content types');
    }

    // Directly create in Strapi - throw error if fails
    await this.createContentTypeInStrapi(createDto, userRole);

    // Return the created content type from Strapi
    return await this.getContentType(createDto.name, userRole);
  }

  /**
   * Create content type in Strapi using the Content-Type Builder API
   * This matches how Strapi creates content types programmatically
   */
  private async createContentTypeInStrapi(createDto: CreateContentTypeDto, userRole: string): Promise<void> {
    // Use the kind from DTO, default to 'collectionType' if not specified
    const kind = createDto.kind || 'collectionType';

    // Transform our DTO format to Strapi's schema format
    const strapiSchema: any = {
      kind: kind,
      collectionName: createDto.name,
      info: {
        singularName: createDto.name,
        pluralName: createDto.name,
        displayName: createDto.displayName,
        description: createDto.description || '',
      },
      options: {
        draftAndPublish: true, // Enable draft/publish workflow
      },
      pluginOptions: {},
      attributes: this.transformAttributesToStrapiFormat(createDto.attributes || {}),
    };

    // For single types, remove collectionName (Strapi doesn't use it for single types)
    if (kind === 'singleType') {
      delete strapiSchema.collectionName;
    }

    // Only admin can create content types in Strapi via Content-Type Builder API
    // Editor role doesn't have permission for this endpoint
    if (userRole !== 'admin') {
      throw new Error('Only admin role can create content types in Strapi');
    }

    try {
      await this.proxyUserService.forwardRequestToStrapi(
        'POST',
        '/api/content-type-builder/content-types',
        strapiSchema,
        'admin', // Must use admin proxy user
      );
    } catch (error: any) {
      // If it's already an HttpException, re-throw it
      if (error instanceof HttpException) {
        throw error;
      }
      // Re-throw with more context, preserving Strapi error
      if (error.response) {
        this.handleStrapiError(error, 'Failed to create content type in Strapi');
      } else {
        const errorMessage = error?.message || 'Unknown error occurred';
        throw new Error(`Failed to create content type in Strapi: ${errorMessage}`);
      }
    }
  }

  /**
   * Transform attributes from our format to Strapi's schema format
   */
  private transformAttributesToStrapiFormat(attributes: Record<string, any>): Record<string, any> {
    const strapiAttributes: Record<string, any> = {};

    for (const [fieldName, fieldConfig] of Object.entries(attributes)) {
      const fieldType = fieldConfig.type;
      const strapiAttribute: any = {
        type: this.mapFieldTypeToStrapi(fieldType),
      };

      // Map common properties
      if (fieldConfig.required !== undefined) {
        strapiAttribute.required = fieldConfig.required;
      }

      if (fieldConfig.unique !== undefined) {
        strapiAttribute.unique = fieldConfig.unique;
      }

      if (fieldConfig.default !== undefined) {
        strapiAttribute.default = fieldConfig.default;
      }

      // Type-specific configurations
      switch (fieldType) {
        case 'string':
        case 'text':
          if (fieldConfig.minLength !== undefined) {
            strapiAttribute.minLength = fieldConfig.minLength;
          }
          if (fieldConfig.maxLength !== undefined) {
            strapiAttribute.maxLength = fieldConfig.maxLength;
          }
          break;

        case 'integer':
        case 'biginteger':
        case 'float':
        case 'decimal':
          if (fieldConfig.min !== undefined) {
            strapiAttribute.min = fieldConfig.min;
          }
          if (fieldConfig.max !== undefined) {
            strapiAttribute.max = fieldConfig.max;
          }
          break;

        case 'enumeration':
          if (fieldConfig.enum) {
            strapiAttribute.enum = fieldConfig.enum;
          }
          break;

        case 'uid':
          strapiAttribute.targetField = fieldConfig.targetField;
          break;

        case 'media':
          strapiAttribute.allowedTypes = fieldConfig.allowedTypes || ['images', 'files', 'videos'];
          strapiAttribute.multiple = fieldConfig.multiple || false;
          break;

        case 'relation':
          if (fieldConfig.relation) {
            strapiAttribute.relation = fieldConfig.relation;
          }
          if (fieldConfig.target) {
            strapiAttribute.target = fieldConfig.target;
          }
          break;

        case 'component':
          if (fieldConfig.component) {
            strapiAttribute.component = fieldConfig.component;
          }
          strapiAttribute.repeatable = fieldConfig.repeatable || false;
          break;
      }

      strapiAttributes[fieldName] = strapiAttribute;
    }

    return strapiAttributes;
  }

  /**
   * Map our field type names to Strapi's field type names
   */
  private mapFieldTypeToStrapi(type: string): string {
    const typeMap: Record<string, string> = {
      string: 'string',
      text: 'text',
      richtext: 'richtext',
      email: 'email',
      password: 'password',
      enumeration: 'enumeration',
      date: 'date',
      time: 'time',
      datetime: 'datetime',
      timestamp: 'timestamp',
      integer: 'integer',
      biginteger: 'biginteger',
      float: 'float',
      decimal: 'decimal',
      json: 'json',
      boolean: 'boolean',
      media: 'media',
      relation: 'relation',
      component: 'component',
      dynamiczone: 'dynamiczone',
      uid: 'uid',
    };

    return typeMap[type.toLowerCase()] || type;
  }

  async getContentItems(contentType: string, params: any, userRole: string) {
    // Get the correct plural name for the content type (e.g., "studies" not "studys")
    const pluralName = await this.getPluralName(contentType, userRole);

    // Add 'status': 'draft' to include both published and draft content in Strapi 5.x
    const queryParams = new URLSearchParams({
      // 'status': 'draft', // Include both published and draft content
      ...params, // Merge with any additional params from frontend
    });

    const url = `/api/${pluralName}?${queryParams.toString()}`;

    try {
      // Directly call Strapi - throw error if fails
      const response = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        url,
        undefined,
        userRole,
      );

      return response;
    } catch (error: any) {
      this.handleStrapiError(error, `Failed to get content items from ${contentType}`);
    }
  }

  async getContentItem(contentType: string, id: string, userRole: string) {
    // Get the correct plural name for the content type (e.g., "studies" not "studys")
    const pluralName = await this.getPluralName(contentType, userRole);

    // Viewer role can only access published content
    // Admin, Editor, and Author roles can access both published and draft content
    const isViewer = userRole.toLowerCase() === 'viewer';

    // Directly call Strapi - throw error if fails
    // In Strapi 5.x, try numeric ID first
    try {
      // For viewers: Only try published content (no status parameter)
      // For other roles: Try with status=draft to include both published and draft
      let url = `/api/${pluralName}/${id}?populate=*`;
      if (!isViewer) {
        url += '&status=draft'; // Include draft content for non-viewers
      }

      const response = await this.proxyUserService.forwardRequestToStrapi(
        'GET',
        url,
        undefined,
        userRole,
      );

      console.log('response..........................', response);
      return response;
    } catch (error: any) {
      // Log the error for debugging
      this.logger.error(`Error getting content item ${id} from ${contentType} (role: ${userRole}):`, {
        status: error.response?.status,
        statusText: error.response?.statusText,
        message: error.message,
        url: error.config?.url,
      });

      // For viewers, if 403 (Forbidden) or 401 (Unauthorized), the content might be draft or token issue
      // For 404, try alternative methods
      if (isViewer) {
        if (error.response?.status === 403 || error.response?.status === 401) {
          // Viewer doesn't have permission - might be draft content or token issue
          this.logger.warn(`Viewer: Access denied (${error.response?.status}) for ${id}. Content might be in draft status.`);
          throw new ForbiddenException(`You don't have permission to access this content. It may be in draft status.`);
        } else if (error.response?.status === 404) {
          // Try using documentId filter for published content
          this.logger.debug(`Viewer: Content item ${id} not found, trying documentId filter for published content`);
          try {
            const response = await this.proxyUserService.forwardRequestToStrapi(
              'GET',
              `/api/${pluralName}?filters[documentId][$eq]=${id}`,
              undefined,
              userRole,
            );
            // If found, return the first item
            if (response?.data && Array.isArray(response.data) && response.data.length > 0) {
              return { data: response.data[0] };
            }
            throw new NotFoundException(`Content item with ID '${id}' not found`);
          } catch (docIdError: any) {
            this.logger.error(`Viewer: Failed to get content item ${id} from ${contentType}:`, {
              documentIdError: docIdError.response?.status,
            });
            throw new NotFoundException(`Content item with ID '${id}' not found in content type '${contentType}'`);
          }
        }
      }

      // For non-viewers: If 404, try with publicationState=preview to include draft content
      if (!isViewer && error.response?.status === 404) {
        this.logger.debug(`Content item ${id} not found with status=draft, trying with publicationState=preview`);
        try {
          const response = await this.proxyUserService.forwardRequestToStrapi(
            'GET',
            `/api/${pluralName}/${id}?publicationState=preview`,
            undefined,
            userRole,
          );
          return response;
        } catch (previewError: any) {
          // If still 404, try using documentId filter with status=draft (in case id is actually a documentId)
          this.logger.debug(`Content item ${id} not found with preview, trying documentId filter with status=draft`);
          try {
            const response = await this.proxyUserService.forwardRequestToStrapi(
              'GET',
              `/api/${pluralName}?filters[documentId][$eq]=${id}&status=draft`,
              undefined,
              userRole,
            );
            // If found, return the first item
            if (response?.data && Array.isArray(response.data) && response.data.length > 0) {
              return { data: response.data[0] };
            }
            throw new NotFoundException(`Content item with ID '${id}' not found`);
          } catch (docIdError: any) {
            // If all attempts fail, throw the original error
            this.logger.error(`Failed to get content item ${id} from ${contentType}:`, {
              numericIdError: error.response?.status,
              previewError: previewError.response?.status,
              documentIdError: docIdError.response?.status,
            });
            throw new NotFoundException(`Content item with ID '${id}' not found in content type '${contentType}'`);
          }
        }
      }

      // Re-throw non-404 errors with proper error handling
      this.handleStrapiError(error, `Failed to get content item ${id} from ${contentType}`);
    }
  }

  async createContentItem(contentType: string, data: any, userRole: string) {
    // Get the correct plural name for the content type (e.g., "studies" not "studys")
    const pluralName = await this.getPluralName(contentType, userRole);


    try {
      // Directly call Strapi - throw error if fails
      const response = await this.proxyUserService.forwardRequestToStrapi(
        'POST',
        `/api/${pluralName}`,
        {
          data: {
            ...data,
            publishedAt: null
          }
        },
        userRole,
      );

      return response;
    } catch (error: any) {
      this.handleStrapiError(error, `Failed to create content item in ${contentType}`);
    }
  }

  async updateContentItem(contentType: string, id: string, data: any, userRole: string) {
    // Get the correct plural name for the content type (e.g., "studies" not "studys")
    const pluralName = await this.getPluralName(contentType, userRole);

    try {
      // Directly call Strapi - throw error if fails
      const response = await this.proxyUserService.forwardRequestToStrapi(
        'PUT',
        `/api/${pluralName}/${id}`,
        { data: data },
        userRole,
      );

      return response;
    } catch (error: any) {
      this.handleStrapiError(error, `Failed to update content item ${id} in ${contentType}`);
    }
  }

  async deleteContentItem(contentType: string, id: string, userRole: string) {
    // Get the correct plural name for the content type (e.g., "studies" not "studys")
    const pluralName = await this.getPluralName(contentType, userRole);

    try {
      // Directly call Strapi - throw error if fails
      await this.proxyUserService.forwardRequestToStrapi(
        'DELETE',
        `/api/${pluralName}/${id}`,
        undefined,
        userRole,
      );

      return { success: true };
    } catch (error: any) {
      this.handleStrapiError(error, `Failed to delete content item ${id} from ${contentType}`);
    }
  }

  async uploadFile(file: Express.Multer.File, fileInfo?: { name?: string; folder?: number | null; caption?: string; alternativeText?: string }) {
    console.log("Uploading file:", file.originalname, 'size:', file.size);
    try {
      const response = await this.proxyUserService.uploadFileinStrapi(
        'POST',
        '/upload',
        file,
        fileInfo,
      );
      return response;
    } catch (error: any) {
      this.handleStrapiError(error, `Failed to upload file`);
    }
  }

  async getRelationData(userRole: string, id: string, relationContentType: string) {
    try {
      const url = `/content-manager/relations/${id}/${relationContentType}`;
      const response = await this.proxyUserService.getRelationData(url,
        userRole,
      );
      return response;
    } catch (error: any) {
      this.handleStrapiError(error, `Failed to get relation data`);
    }
  }
}