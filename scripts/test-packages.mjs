/**
 * Installs the built packages into empty projects, the way a consumer would, and starts them.
 *
 * Inside the monorepo every dependency is hoisted and every @dismissible package is linked, so a
 * dependency missing from a package.json goes unnoticed. Here, only declared ones are installed.
 *
 * Needs `npm run build` first, and a Postgres database at
 * DISMISSIBLE_STORAGE_POSTGRES_CONNECTION_STRING (defaults to the docker-compose one).
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONCURRENCY = Math.min(8, availableParallelism());
const POSTGRES_URL =
  process.env.DISMISSIBLE_STORAGE_POSTGRES_CONNECTION_STRING ??
  'postgresql://postgres:postgres@localhost:5432/dismissible';

const workDir = await mkdtemp(join(tmpdir(), 'dismissible-packages-'));

async function packAll() {
  const libs = await readdir(join(root, 'libs'));
  const dirs = ['api', ...libs.map((lib) => `libs/${lib}`)].filter((dir) =>
    existsSync(join(root, dir, 'package.json')),
  );

  const packed = await Promise.all(
    dirs.map(async (dir) => {
      const dist = join(root, 'dist', dir);
      if (!existsSync(join(dist, 'src/index.js'))) {
        throw new Error(`${dir} is not built. Run "npm run build" first.`);
      }
      const { stdout } = await run('npm', ['pack', '--silent', '--pack-destination', workDir], {
        cwd: dist,
      });
      const { name } = JSON.parse(await readFile(join(dist, 'package.json'), 'utf8'));
      return [name, `file:${join(workDir, stdout.trim().split('\n').at(-1))}`];
    }),
  );
  return Object.fromEntries(packed);
}

/** Creates an empty project that depends on one of our packages, plus any `extra` dependencies. */
async function install(tarballs, project, packageName, extra = {}) {
  const cwd = join(workDir, project);
  await mkdir(cwd);
  await writeFile(
    join(cwd, 'package.json'),
    JSON.stringify({
      name: project,
      private: true,
      dependencies: { [packageName]: tarballs[packageName], ...extra },
      // Overrides swap the registry copy for ours, but only for packages something depends on.
      overrides: tarballs,
    }),
  );
  const flags = ['--no-audit', '--no-fund', '--prefer-offline'];
  await run('npm', ['install', ...flags], { cwd });
  // A first install can add undeclared packages that `npm ci` leaves out, as on a consumer's deploy.
  await run('npm', ['ci', ...flags], { cwd });
  return cwd;
}

async function runScript(cwd, script, env = {}) {
  await writeFile(join(cwd, 'check.cjs'), script);
  const { stdout } = await run('node', ['check.cjs'], {
    cwd,
    env: { ...process.env, ...env },
    timeout: 30_000,
  });
  return stdout;
}

/** Starts a Nest app around `moduleOptions` and round-trips an item through the REST API. */
const startCoreApp = (moduleOptions) => `
  require('reflect-metadata');
  const assert = require('node:assert');
  const { Module } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { FastifyAdapter } = require('@nestjs/platform-fastify');
  const { DismissibleModule } = require('@dismissible/nestjs-core');

  class AppModule {}
  Module({ imports: [DismissibleModule.forRoot(${moduleOptions})] })(AppModule);

  (async () => {
    const app = await NestFactory.create(AppModule, new FastifyAdapter(), {
      logger: ['error'],
      abortOnError: false,
    });
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/v1/users/package-test/items/item-' + Date.now();
    const created = await (await fetch(url)).json();
    const fetched = await (await fetch(url)).json();
    assert.ok(created.data.createdAt, JSON.stringify(created));
    assert.deepStrictEqual(fetched, created);
    await app.close();
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
`;

async function getFreePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const NEST_APP = { '@nestjs/platform-fastify': '^11.1.11' };

/** Each package must load on its own, from both CommonJS and ES modules. */
const loadCheck = (name) => ({
  name: `${name} loads`,
  async test(tarballs) {
    const cwd = await install(tarballs, `load-${name.split('/')[1]}`, name);
    await run('node', ['-e', `require('${name}')`], { cwd });
    await run('node', ['--input-type=module', '-e', `await import('${name}')`], { cwd });
  },
});

const startChecks = [
  {
    name: 'core starts with no options',
    async test(tarballs) {
      const cwd = await install(tarballs, 'start-core', '@dismissible/nestjs-core', NEST_APP);
      await runScript(cwd, startCoreApp(''));
    },
  },
  {
    name: 'core starts with postgres storage',
    async test(tarballs) {
      const cwd = await install(tarballs, 'start-postgres', '@dismissible/nestjs-core', {
        ...NEST_APP,
        '@dismissible/nestjs-postgres-storage': tarballs['@dismissible/nestjs-postgres-storage'],
      });
      const env = { ...process.env, DATABASE_URL: POSTGRES_URL };
      // `generate` must leave the bundled client working.
      await run('npx', ['dismissible-prisma', 'generate'], { cwd, env });
      await run('npx', ['dismissible-prisma', 'migrate', 'deploy'], { cwd, env });
      await runScript(
        cwd,
        startCoreApp(`{
          storage: require('@dismissible/nestjs-postgres-storage').PostgresStorageModule.forRoot({
            connectionString: process.env.DATABASE_URL,
          }),
        }`),
        env,
      );
    },
  },
  {
    name: 'dismissible-api command starts',
    async test(tarballs) {
      const cwd = await install(tarballs, 'start-api', '@dismissible/nestjs-api');
      const port = await getFreePort();
      const server = spawn(join(cwd, 'node_modules/.bin/dismissible-api'), {
        cwd,
        env: {
          ...process.env,
          DISMISSIBLE_PORT: String(port),
          DISMISSIBLE_STORAGE_TYPE: 'memory',
          DISMISSIBLE_CACHE_TYPE: '',
          // The default config enables CORS, which requires at least one origin.
          DISMISSIBLE_CORS_ORIGINS: 'http://localhost:3000',
        },
      });
      let output = '';
      server.stdout.on('data', (chunk) => (output += chunk));
      server.stderr.on('data', (chunk) => (output += chunk));
      server.on('error', (error) => (output += error));

      try {
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline && server.exitCode === null) {
          const response = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
          if (response?.ok) {
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        throw new Error(`dismissible-api did not become healthy:\n${output}`);
      } finally {
        server.kill();
      }
    },
  },
];

const failures = [];
try {
  const tarballs = await packAll();
  const queue = [...startChecks, ...Object.keys(tarballs).map(loadCheck)];

  const worker = async () => {
    for (let check = queue.shift(); check; check = queue.shift()) {
      try {
        await check.test(tarballs);
        console.log(`✔ ${check.name}`);
      } catch (error) {
        failures.push(check.name);
        console.error(`✖ ${check.name}\n${error.stdout ?? ''}${error.stderr ?? error.stack}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
} finally {
  await rm(workDir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} package check(s) failed.`);
  process.exit(1);
}
