import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { after, afterEach, test } from 'node:test';

const ensureEmptyEnvFile = (): string => {
  const dir = path.join(tmpdir(), 'mapollo-tests');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const filePath = path.join(dir, 'empty.env');
  if (!existsSync(filePath)) {
    writeFileSync(filePath, '', { encoding: 'utf8' });
  }
  return filePath;
};

const originalArgv = process.argv.slice();
const originalExit = process.exit;
const originalConsoleError = console.error;
const originalApiKey = process.env.GOOGLE_MAPS_API_KEY;
const originalDotenvPath = process.env.DOTENV_CONFIG_PATH;
const emptyEnvPath = ensureEmptyEnvFile();

process.env.DOTENV_CONFIG_PATH = emptyEnvPath;

afterEach(() => {
  process.argv = originalArgv.slice();
  process.exit = originalExit;
  console.error = originalConsoleError;
  if (originalApiKey === undefined) {
    delete process.env.GOOGLE_MAPS_API_KEY;
  } else {
    process.env.GOOGLE_MAPS_API_KEY = originalApiKey;
  }
  process.env.DOTENV_CONFIG_PATH = emptyEnvPath;
});

after(() => {
  if (originalDotenvPath === undefined) {
    delete process.env.DOTENV_CONFIG_PATH;
  } else {
    process.env.DOTENV_CONFIG_PATH = originalDotenvPath;
  }
});

test('crawler script runs the CLI when invoked directly', async () => {
  const cliPath = fileURLToPath(new URL('./crawl.js', import.meta.url));
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  delete process.env.GOOGLE_MAPS_API_KEY;
  process.argv = [process.argv[0] ?? 'node', cliPath];

  const moduleUrl = new URL('./crawl.js?cli-invocation', import.meta.url);
  await import(moduleUrl.href);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('Missing Google Maps API key')));
});

test('crawler script stays idle when not executed as the entry point', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  process.argv = [process.argv[0] ?? 'node', '/not/the/crawl/script'];

  const moduleUrl = new URL('./crawl.js?module-import', import.meta.url);
  await import(moduleUrl.href);

  assert.deepStrictEqual(exitCodes, []);
  assert.deepStrictEqual(errors, []);
});
