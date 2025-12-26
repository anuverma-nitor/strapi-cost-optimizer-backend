import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  Request,
  NotFoundException,
  ForbiddenException,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiBody, ApiConsumes } from '@nestjs/swagger';
import { ContentService } from './content.service';
import { AuditService } from './audit.service';
import { StrapiPermissionGuard } from '../auth/guards/strapi-permission.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/guards/roles.guard';
import { CreateContentTypeDto } from './dto/create-content-type.dto';
import { AzureEasyAuthGuard } from '../auth/guards/azure-easy-auth.guard';


@ApiTags('Content')
@ApiBearerAuth('JWT-auth')
@Controller('api')
@UseGuards(JwtAuthGuard)
// @UseGuards(AzureEasyAuthGuard)
export class ContentController {
  constructor(
    private readonly contentService: ContentService,
    private readonly auditService: AuditService,
  ) { }

  @Get('content-types')
  @ApiOperation({ summary: 'Get all content types' })
  @ApiResponse({ status: 200, description: 'List of content types' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getContentTypes(@Request() req) {
    console.log(`[ContentController] GET ${req.url || '/api/content-types'}`);
    const userRole = req.user?.role || 'viewer';
    const contentTypes = await this.contentService.getContentTypes(userRole);
    return { data: contentTypes };
  }

  @Get('content-types/:slug')
  @ApiOperation({ summary: 'Get specific content type by slug' })
  @ApiParam({ name: 'slug', description: 'Content type slug (e.g., articles, products)' })
  @ApiResponse({ status: 200, description: 'Content type details' })
  @ApiResponse({ status: 404, description: 'Content type not found' })
  async getContentType(@Param('slug') slug: string, @Request() req) {
    console.log(`[ContentController] GET ${req.url || `/api/content-types/${slug}`}`);
    const userRole = req.user?.role || 'viewer';
    const contentType = await this.contentService.getContentType(slug, userRole);
    return { data: contentType };
  }

  @Post('content-types')
  @UseGuards(StrapiPermissionGuard)
  @Roles('admin', 'editor', 'author')
  @ApiOperation({ summary: 'Create a new content type' })
  @ApiBody({ type: CreateContentTypeDto })
  @ApiResponse({ status: 201, description: 'Content type created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request - validation failed' })
  @ApiResponse({ status: 403, description: 'Forbidden - insufficient permissions' })
  @ApiResponse({ status: 409, description: 'Content type already exists' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async createContentType(@Body() createDto: CreateContentTypeDto, @Request() req) {
    console.log(`[ContentController] POST ${req.url || '/api/content-types'}`);
    const userRole = req.user?.role || 'viewer';
    const contentType = await this.contentService.createContentType(createDto, userRole);
    return { data: contentType };
  }

  @Get('getRelation')
  @ApiOperation({ summary: 'Get relation data' })
  @ApiResponse({ status: 200, description: 'Relation data' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getRelation(@Request() req) {
    console.log(`[ContentController] GET ${req.url || '/api/getRelation'}`);
    const userRole = req.user?.role || 'viewer';
    const id = req?.query?.id;
    const relationContentType = req?.query?.relationContentType;
    console.log("relationContentType.............", relationContentType);
    const relation = await this.contentService.getRelationData(userRole, id, relationContentType);
    return { data: relation };
  }



  @Post('upload')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({ summary: 'Upload file to Strapi media library' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'The file to upload',
        },
        fileInfo: {
          type: 'string',
          description: 'Optional JSON string with file metadata: { name, folder, caption, alternativeText }',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'File uploaded successfully' })
  @ApiResponse({ status: 400, description: 'Bad request - validation failed' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async uploadFile(@UploadedFile() file: Express.Multer.File, @Body('fileInfo') fileInfoStr: string, @Request() req) {
    console.log(`[ContentController] POST ${req.url || '/api/upload'}`);
    console.log('Uploaded file:', file?.originalname, 'size:', file?.size);

    // Parse fileInfo if provided
    let fileInfo: { name?: string; folder?: number | null; caption?: string; alternativeText?: string } | undefined;
    if (fileInfoStr) {
      try {
        fileInfo = JSON.parse(fileInfoStr);
        console.log('File info:', fileInfo);
      } catch (e) {
        console.warn('Failed to parse fileInfo:', e);
      }
    }

    return this.contentService.uploadFile(file, fileInfo);
  }

  // Specific routes must come before catch-all routes
  // Exclude 'dashboard', 'auth', 'api-docs', 'health' from content type matching
  @Get(':contentType')
  @ApiOperation({ summary: 'Get all items of a content type' })
  @ApiParam({ name: 'contentType', description: 'Content type name (e.g., articles)' })
  @ApiResponse({ status: 200, description: 'List of content items' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Content type not found' })
  async getContentItems(
    @Param('contentType') contentType: string,
    @Query() params: any,
    @Request() req,
  ) {
    console.log(`[ContentController] GET ${req.url || `/api/${contentType}`}`);

    // Exclude reserved paths from being treated as content types
    const reservedPaths = ['dashboard', 'auth', 'api-docs', 'health', 'swagger', 'upload', 'content-types'];
    if (reservedPaths.includes(contentType)) {
      throw new NotFoundException(`Path '/api/${contentType}' not found`);
    }

    const userRole = req.user?.role || 'viewer';
    return this.contentService.getContentItems(contentType, params, userRole);
  }

  @Get(':contentType/:id')
  @ApiOperation({ summary: 'Get specific content item by ID' })
  @ApiParam({ name: 'contentType', description: 'Content type name' })
  @ApiParam({ name: 'id', description: 'Content item ID' })
  @ApiResponse({ status: 200, description: 'Content item details' })
  @ApiResponse({ status: 404, description: 'Content item not found' })
  async getContentItem(
    @Param('contentType') contentType: string,
    @Param('id') id: string,
    @Request() req,
  ) {
    console.log(`[ContentController] GET ${req.url || `/api/${contentType}/${id}`}`);

    // Exclude reserved paths
    const reservedPaths = ['dashboard', 'auth', 'api-docs', 'health', 'swagger', 'upload', 'content-types'];
    if (reservedPaths.includes(contentType)) {
      throw new NotFoundException(`Path '/api/${contentType}/${id}' not found`);
    }

    const userRole = req.user?.role || 'viewer';
    return this.contentService.getContentItem(contentType, id, userRole);
  }

  @Post(':contentType')
  @UseGuards(StrapiPermissionGuard)
  @Roles('admin', 'editor', 'author')
  @ApiOperation({ summary: 'Create new content item' })
  @ApiParam({ name: 'contentType', description: 'Content type name' })
  @ApiResponse({ status: 201, description: 'Content item created successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Viewer role cannot create content' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async createContentItem(
    @Param('contentType') contentType: string,
    @Body() data: any,
    @Request() req,
  ) {
    console.log(`[ContentController] POST ${req.url || `/api/${contentType}`}`);

    // Exclude reserved paths
    const reservedPaths = ['dashboard', 'auth', 'api-docs', 'health', 'swagger', 'upload', 'content-types'];
    if (reservedPaths.includes(contentType)) {
      throw new NotFoundException(`Path '/api/${contentType}' not found`);
    }
    console.log('req.user..........................', req.user);
    const userRole = req.user?.role || 'viewer';
    const customUserId = req.user?.userId; // Get custom user ID from JWT token

    // Create content item
    const response = await this.contentService.createContentItem(contentType, data, userRole);

    // Log audit trail (async, don't wait - non-blocking)
    if (response?.data) {
      // Use documentId if available (Strapi 5.x), otherwise use numeric id
      const contentId = response.data.documentId || response.data.id;
      // Extract content name/title from response
      const contentName = response.data.title || response.data.name || response.data.heading || response.data.label || null;

      this.auditService.logOperation({
        contentId: String(contentId),
        action: 'created',
        customUserId: customUserId || null,
        contentType: contentType,
        contentName: contentName,
      }).catch(err => {
        console.error('Failed to log audit trail for create:', err);
      });
    }

    return response;
  }

  @Put(':contentType/:id')
  @UseGuards(StrapiPermissionGuard)
  @Roles('admin', 'editor', 'author')
  @ApiOperation({ summary: 'Update content item' })
  @ApiParam({ name: 'contentType', description: 'Content type name' })
  @ApiParam({ name: 'id', description: 'Content item ID' })
  @ApiResponse({ status: 200, description: 'Content item updated successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Viewer role cannot update content or Author cannot update others\' content' })
  @ApiResponse({ status: 404, description: 'Content item not found' })
  async updateContentItem(
    @Param('contentType') contentType: string,
    @Param('id') id: string,
    @Body() data: any,
    @Request() req,
  ) {
    console.log(`[ContentController] PUT ${req.url || `/api/${contentType}/${id}`}`);

    // Exclude reserved paths
    const reservedPaths = ['dashboard', 'auth', 'api-docs', 'health', 'swagger', 'upload', 'content-types'];
    if (reservedPaths.includes(contentType)) {
      throw new NotFoundException(`Path '/api/${contentType}/${id}' not found`);
    }

    const userRole = req.user?.role || 'viewer';
    const customUserId = req.user?.userId; // Get custom user ID from JWT token

    // For author role, check if user owns this content
    if (userRole.toLowerCase() === 'author' && customUserId) {
      // Get content item to find documentId or id for audit log lookup
      let contentIdForCheck = id;
      try {
        const existingItem = await this.contentService.getContentItem(contentType, id, userRole);
        contentIdForCheck = existingItem?.data?.documentId || existingItem?.data?.id || id;
      } catch (err) {
        // If we can't get the item, use the id parameter
        console.warn(`Could not get content item for ownership check, using id parameter: ${err}`);
      }

      // Check ownership via audit log
      const isOwner = await this.auditService.isContentOwner(String(contentIdForCheck), customUserId);
      if (!isOwner) {
        throw new ForbiddenException('You can only update your own content');
      }
    }

    // Update content item
    const response = await this.contentService.updateContentItem(contentType, id, data, userRole);

    // Log audit trail (async, don't wait - non-blocking)
    // Try to get documentId from response if available, otherwise use the id parameter
    const contentId = response?.data?.documentId || id;
    // Extract content name/title from response (use updated data if available, otherwise from response)
    const contentName = response?.data?.title ||
      response?.data?.name ||
      response?.data?.heading ||
      response?.data?.label ||
      data?.title ||
      data?.name ||
      null;

    this.auditService.logOperation({
      contentId: String(contentId),
      action: 'updated',
      customUserId: customUserId || null,
      contentType: contentType,
      contentName: contentName,
    }).catch(err => {
      console.error('Failed to log audit trail for update:', err);
    });

    return response;
  }

  @Delete(':contentType/:id')
  @UseGuards(StrapiPermissionGuard)
  @Roles('admin', 'author')
  @ApiOperation({ summary: 'Delete content item (admin or author for own content)' })
  @ApiParam({ name: 'contentType', description: 'Content type name' })
  @ApiParam({ name: 'id', description: 'Content item ID' })
  @ApiResponse({ status: 200, description: 'Content item deleted successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Only admin can delete any content, authors can only delete their own' })
  @ApiResponse({ status: 404, description: 'Content item not found' })
  async deleteContentItem(
    @Param('contentType') contentType: string,
    @Param('id') id: string,
    @Request() req,
  ) {
    console.log(`[ContentController] DELETE ${req.url || `/api/${contentType}/${id}`}`);

    // Exclude reserved paths
    const reservedPaths = ['dashboard', 'auth', 'api-docs', 'health', 'swagger', 'upload', 'content-types'];
    if (reservedPaths.includes(contentType)) {
      throw new NotFoundException(`Path '/api/${contentType}/${id}' not found`);
    }

    const userRole = req.user?.role || 'viewer';
    const customUserId = req.user?.userId; // Get custom user ID from JWT token

    // Get content item info before deletion to ensure we have the correct contentId (documentId if available)
    let contentIdForAudit = id;
    let contentNameForAudit = null;
    try {
      const itemBeforeDelete = await this.contentService.getContentItem(contentType, id, userRole);
      if (itemBeforeDelete?.data?.documentId) {
        contentIdForAudit = itemBeforeDelete.data.documentId;
      } else if (itemBeforeDelete?.data?.id) {
        contentIdForAudit = String(itemBeforeDelete.data.id);
      }
      // Extract content name/title before deletion
      if (itemBeforeDelete?.data) {
        contentNameForAudit = itemBeforeDelete.data.title ||
          itemBeforeDelete.data.name ||
          itemBeforeDelete.data.heading ||
          itemBeforeDelete.data.label ||
          null;
      }

      // For author role, check if user owns this content
      if (userRole.toLowerCase() === 'author' && customUserId) {
        const isOwner = await this.auditService.isContentOwner(String(contentIdForAudit), customUserId);
        if (!isOwner) {
          throw new ForbiddenException('You can only delete your own content');
        }
      }
    } catch (err) {
      // If it's a ForbiddenException, re-throw it
      if (err instanceof ForbiddenException) {
        throw err;
      }
      // If we can't get the item, use the id parameter
      console.warn(`Could not get content item before delete for audit log, using id parameter: ${err}`);
    }

    // Delete content item from Strapi
    await this.contentService.deleteContentItem(contentType, id, userRole);

    // IMPORTANT: Create a new audit log entry with action='deleted'
    // This does NOT delete existing audit logs (created/updated entries remain intact)
    // The audit log table maintains a complete history of all operations
    this.auditService.logOperation({
      contentId: String(contentIdForAudit),
      action: 'deleted',
      customUserId: customUserId || null,
      contentType: contentType,
      contentName: contentNameForAudit,
    }).catch(err => {
      console.error('Failed to log audit trail for delete:', err);
    });

    return { success: true };
  }

  @Get(':contentType/:id/ownership')
  @ApiOperation({ summary: 'Check content ownership (for frontend)' })
  @ApiParam({ name: 'contentType', description: 'Content type name' })
  @ApiParam({ name: 'id', description: 'Content item ID' })
  @ApiResponse({ status: 200, description: 'Ownership check result' })
  @ApiResponse({ status: 404, description: 'Content item not found' })
  async checkContentOwnership(
    @Param('contentType') contentType: string,
    @Param('id') id: string,
    @Request() req,
  ) {
    console.log(`[ContentController] GET ${req.url || `/api/${contentType}/${id}/ownership`}`);

    // Exclude reserved paths
    const reservedPaths = ['dashboard', 'auth', 'api-docs', 'health', 'swagger', 'upload', 'content-types'];
    if (reservedPaths.includes(contentType)) {
      throw new NotFoundException(`Path '/api/${contentType}/${id}/ownership' not found`);
    }

    const userRole = req.user?.role || 'viewer';
    const customUserId = req.user?.userId;

    // Get content item to find documentId or id for audit log lookup
    let contentIdForCheck = id;
    try {
      const existingItem = await this.contentService.getContentItem(contentType, id, userRole);
      contentIdForCheck = existingItem?.data?.documentId || existingItem?.data?.id || id;
    } catch (err) {
      // If we can't get the item, use the id parameter
      console.warn(`Could not get content item for ownership check, using id parameter: ${err}`);
    }

    // Check ownership via audit log
    let isOwner = false;
    if (customUserId) {
      isOwner = await this.auditService.isContentOwner(String(contentIdForCheck), customUserId);
    }

    // Get creator info
    const creatorId = await this.auditService.getContentCreator(String(contentIdForCheck));

    return {
      isOwner,
      creatorId,
      currentUserId: customUserId || null,
      canEdit: userRole.toLowerCase() === 'admin' ||
        userRole.toLowerCase() === 'editor' ||
        (userRole.toLowerCase() === 'author' && isOwner),
    };
  }
}

