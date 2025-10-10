#!/usr/bin/env node
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDefaultRunnerFactory, runCrawlerCli } from '../src/crawlerService.js';

const cliUrl = new URL(import.meta.url);
cliUrl.search = '';
cliUrl.hash = '';
const cliPath = fileURLToPath(cliUrl);

const invokedAsScript =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === cliPath;

const factory = createDefaultRunnerFactory();

if (invokedAsScript) {
  void runCrawlerCli(factory);
}
