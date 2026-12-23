import { ApiParam } from '@nestjs/swagger';
import { VALIDATION_CONSTANTS } from '../../validation/dismissible-input.dto';

/**
 * OpenAPI schema for user and item IDs, built from the same constants the API validates with.
 */
export const ID_API_SCHEMA = {
  type: 'string',
  minLength: VALIDATION_CONSTANTS.ID_MIN_LENGTH,
  maxLength: VALIDATION_CONSTANTS.ID_MAX_LENGTH,
  pattern: VALIDATION_CONSTANTS.ID_PATTERN.source,
};

/**
 * Documents the `userId` path parameter.
 */
export const ApiUserIdParam = () =>
  ApiParam({
    name: 'userId',
    description: `User identifier (max length: ${VALIDATION_CONSTANTS.ID_MAX_LENGTH} characters)`,
    example: 'user-123',
    schema: ID_API_SCHEMA,
  });

/**
 * Documents the `itemId` path parameter.
 */
export const ApiItemIdParam = () =>
  ApiParam({
    name: 'itemId',
    description: `Unique identifier for the dismissible item (max length: ${VALIDATION_CONSTANTS.ID_MAX_LENGTH} characters)`,
    example: 'welcome-banner-v2',
    schema: ID_API_SCHEMA,
  });
