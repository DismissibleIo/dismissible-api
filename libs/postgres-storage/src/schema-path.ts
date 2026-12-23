import { join } from 'path';

/**
 * Returns the absolute path to the Prisma schema file.
 * To run Prisma commands, use `npx dismissible-prisma`, which already points at this schema.
 */
export function getPrismaSchemaPath(): string {
  return join(__dirname, '..', 'prisma', 'schema.prisma');
}
