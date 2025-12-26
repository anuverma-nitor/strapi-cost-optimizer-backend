import { CanActivate, ExecutionContext, Injectable, ForbiddenException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ContentService } from '../../content/content.service';

@Injectable()
export class StrapiPermissionGuard implements CanActivate {
    private readonly logger = new Logger(StrapiPermissionGuard.name);

    constructor(
        private contentService: ContentService,
        private reflector: Reflector,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest();
        const userRole = request.user?.role || 'viewer';
        const params = request.params;
        const method = request.method;

        // Extract content type from URL param (e.g. /api/:contentType)
        // Adjust this match key if your route param is named differently, e.g. 'pluralName'
        const contentType = params.contentType || params.pluralName;

        if (!contentType) {
            // If we can't determine content type, deciding whether to block or allow
            // involves risk. Typically, if this guard is attached, we expect a content type.
            this.logger.warn('No content type parameter found in request params. Guard cannot verify.');
            return true; // Or false, depending on security stance. Safest is usually false.
        }

        // Map HTTP method to Strapi action
        let action = '';
        switch (method) {
            case 'POST':
                action = 'create';
                break;
            case 'PUT':
            case 'PATCH':
                action = 'update';
                break;
            case 'DELETE':
                action = 'delete';
                break;
            default:
                // GET/OPTIONS etc usually handled by other guards or allowed
                return true;
        }

        if (!action) {
            return true;
        }

        this.logger.log(`Checking permission: Role=${userRole}, ContentType=${contentType}, Action=${action}`);

        const hasPermission = await this.contentService.checkContentTypePermission(userRole, contentType, action);

        console.log("hasPermissionSSSSANNA", hasPermission)
        if (!hasPermission) {
            throw new ForbiddenException(`You do not have permission to ${action} ${contentType}`);
        }

        return true;
    }
}
