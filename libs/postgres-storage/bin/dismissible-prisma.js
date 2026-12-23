#!/usr/bin/env node

/**
 * CLI helper for @dismissible/nestjs-postgres-storage
 * Runs Prisma commands with the correct schema and config paths.
 *
 * Usage:
 *   npx dismissible-prisma migrate dev
 *   npx dismissible-prisma migrate deploy
 *   npx dismissible-prisma db push
 *   npx dismissible-prisma studio
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const configPath = path.join(__dirname, '..', 'prisma.config.mjs');
const schemaPath = path.join(__dirname, '..', 'prisma', 'schema.prisma');
const args = process.argv.slice(2);

if (args.length === 0) {
  console.log(`
@dismissible/nestjs-postgres-storage - Prisma CLI Helper

Usage:
  npx dismissible-prisma <command> [options]

Commands:
  migrate dev       Create and apply migrations (development)
  migrate deploy    Apply pending migrations (production)
  migrate reset     Reset database and apply all migrations
  db push           Push schema to database without migrations
  db pull           Pull schema from database
  studio            Open Prisma Studio

Examples:
  npx dismissible-prisma migrate dev --name init
  npx dismissible-prisma db push

Config location: ${configPath}
Schema location: ${schemaPath}
`);
  process.exit(0);
}

// The published package ships a compiled Prisma client. Regenerating it would replace the JavaScript
// with TypeScript that Node can't load, so `generate` only runs from this package's source.
const hasCompiledClient = fs.existsSync(path.join(__dirname, '..', 'src', 'index.js'));

if (args[0] === 'generate' && hasCompiledClient) {
  console.log(
    'Skipping generate: @dismissible/nestjs-postgres-storage already includes its Prisma client.',
  );
  process.exit(0);
}

// Use the Prisma version this package depends on, not whichever one the consumer has installed.
const prismaPackagePath = require.resolve('prisma/package.json');
const prismaCliPath = path.join(
  path.dirname(prismaPackagePath),
  require(prismaPackagePath).bin.prisma,
);

console.log(`Running: prisma ${args.join(' ')}\n`);

try {
  execFileSync(process.execPath, [prismaCliPath, ...args, '--config', configPath], {
    stdio: 'inherit',
  });
} catch (error) {
  process.exit(error.status || 1);
}
