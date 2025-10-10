import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'node:test';

import {
  CrawlerConfigError,
  callPlacesApi,
  getStringArg,
  parseArgs,
  resolveLocationRestriction,
  runCrawler,
  runCrawlerCli,
  toHalfStep,
  type FetchLike,
  type Logger,
  type RunnerFactory,
  type SearchTextRequest,
  type SearchTextResponse,
} from './crawl.js';
import type { PlaceUpsertInput } from '../src/placesRepository.js';

const originalApiKey = process.env.GOOGLE_MAPS_API_KEY;

const makeJsonResponse = (
  data: unknown,
  options: { ok?: boolean; status?: number; text?: string } = {},
): Response =>
  ({
    ok: options.ok ?? true,
    status: options.status ?? 200,
    async json() {
      return data as SearchTextResponse;
    },
    async text() {
      return options.text ?? JSON.stringify(data);
    },
  }) as unknown as Response;

test('parseArgs collects key/value pairs and standalone flags', () => {
  const args = parseArgs(['--query', 'coffee', '--dry-run', '--limit', '10', 'ignored']);
  assert.deepStrictEqual(args, { query: 'coffee', 'dry-run': true, limit: '10' });
});

test('getStringArg filters out non-string values', () => {
  assert.strictEqual(getStringArg('hello'), 'hello');
  assert.strictEqual(getStringArg(true), undefined);
  assert.strictEqual(getStringArg(undefined), undefined);
});

test('toHalfStep rounds numbers down to the nearest 0.5 increment', () => {
  assert.strictEqual(toHalfStep(4.2), 4);
  assert.strictEqual(toHalfStep(4.9), 4.5);
  assert.strictEqual(toHalfStep(5.0), 5);
});

test('callPlacesApi posts the search payload and returns the parsed response', async () => {
  const payload: SearchTextResponse = { places: [{ id: 'abc' }] };
  const fetchCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchStub: FetchLike = async (input, init) => {
    fetchCalls.push({ url: String(input), init });
    return makeJsonResponse(payload);
  };

  const response = await callPlacesApi(fetchStub, 'secret', { textQuery: 'coffee' }, 'mask');
  assert.deepStrictEqual(response, payload);
  assert.match(fetchCalls[0]!.url, /places:searchText\?key=secret/);
  assert.strictEqual(fetchCalls[0]!.init?.method, 'POST');
  assert.deepStrictEqual(JSON.parse(fetchCalls[0]!.init?.body as string), { textQuery: 'coffee' });
});

test('callPlacesApi throws for unsuccessful responses', async () => {
  const fetchStub: FetchLike = async () =>
    makeJsonResponse({ error: 'nope' }, { ok: false, status: 500, text: 'nope' });

  await assert.rejects(
    callPlacesApi(fetchStub, 'secret', { textQuery: 'coffee' }, 'mask'),
    /Places API error \(500\): nope/,
  );
});

test('resolveLocationRestriction prefers viewport bounds when available', async () => {
  const logs: string[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: (...args) => warns.push(args.join(' ')),
    error: (...args) => errors.push(args.join(' ')),
  };

  const callApi = async (request: SearchTextRequest, fieldMask: string): Promise<SearchTextResponse> => {
    assert.strictEqual(request.textQuery, 'Lisbon');
    assert.strictEqual(request.pageSize, 1);
    assert.strictEqual(fieldMask, 'places.displayName,places.location,places.viewport');
    return {
      places: [
        {
          displayName: { text: 'Lisboa' },
          viewport: {
            low: { latitude: 38.713, longitude: -9.1403 },
            high: { latitude: 38.748, longitude: -9.0903 },
          },
        },
      ],
    };
  };

  const restriction = await resolveLocationRestriction(callApi, 'Lisbon', logger);
  assert.deepStrictEqual(restriction, {
    rectangle: {
      low: { latitude: 38.713, longitude: -9.1403 },
      high: { latitude: 38.748, longitude: -9.0903 },
    },
  });
  assert.strictEqual(warns.length, 0);
  assert.strictEqual(errors.length, 0);
  assert.ok(logs.some((entry) => entry.includes('Using viewport for Lisboa')));
});

test('resolveLocationRestriction falls back, warns, and logs errors for failures', async () => {
  const logs: string[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: (...args) => warns.push(args.join(' ')),
    error: (...args) => errors.push(args.join(' ')),
  };

  const viewportFallback = await resolveLocationRestriction(
    async () => ({
      places: [
        {
          viewport: {
            low: { latitude: 10.1, longitude: 20.2 },
            high: { latitude: 10.5, longitude: 20.6 },
          },
        },
      ],
    }),
    'Fallback City',
    logger,
  );
  assert.deepStrictEqual(viewportFallback, {
    rectangle: {
      low: { latitude: 10.1, longitude: 20.2 },
      high: { latitude: 10.5, longitude: 20.6 },
    },
  });

  const pointRestriction = await resolveLocationRestriction(
    async () => ({
      places: [
        {
          displayName: { text: 'Point Landmark' },
          location: { latitude: 1.23, longitude: 3.21 },
        },
      ],
    }),
    'Point City',
    logger,
  );
  assert.deepStrictEqual(pointRestriction, {
    rectangle: {
      low: { latitude: 1.23, longitude: 3.21 },
      high: { latitude: 1.23, longitude: 3.21 },
    },
  });

  const namelessPoint = await resolveLocationRestriction(
    async () => ({
      places: [
        {
          location: { latitude: 2.22, longitude: 3.33 },
        },
      ],
    }),
    'Nameless Point',
    logger,
  );
  assert.deepStrictEqual(namelessPoint, {
    rectangle: {
      low: { latitude: 2.22, longitude: 3.33 },
      high: { latitude: 2.22, longitude: 3.33 },
    },
  });

  const partialPoint = await resolveLocationRestriction(
    async () => ({
      places: [
        {
          location: { latitude: 9.87, longitude: null as unknown as number },
        },
      ],
    }),
    'Partial City',
    logger,
  );
  assert.strictEqual(partialPoint, undefined);

  const noGeometry = await resolveLocationRestriction(
    async () => ({
      places: [
        {
          displayName: { text: 'Nowhere' },
        },
      ],
    }),
    'Nowhere',
    logger,
  );
  assert.strictEqual(noGeometry, undefined);

  const noResults = await resolveLocationRestriction(async () => ({ places: [] }), 'Empty', logger);
  assert.strictEqual(noResults, undefined);

  const failure = await resolveLocationRestriction(
    async () => {
      throw new Error('boom');
    },
    'Failure City',
    logger,
  );
  assert.strictEqual(failure, undefined);

  assert.ok(logs.some((entry) => entry.includes('Using viewport for Fallback City')));
  assert.ok(logs.some((entry) => entry.includes('Using point location for Point Landmark')));
  assert.ok(logs.some((entry) => entry.includes('Using point location for Nameless Point')));
  assert.ok(warns.some((entry) => entry.includes('No viewport or location found')));
  assert.ok(warns.some((entry) => entry.includes('No places found for location "Empty".')));
  assert.ok(errors.some((entry) => entry.includes('Failure City')));
});

test('runCrawler processes pages, filters places, and saves matches', async () => {
  const logs: string[] = [];
  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: () => {},
    error: () => {},
  };
  const saved: PlaceUpsertInput[] = [];
  const sleepCalls: number[] = [];

  interface FetchCall {
    url: string;
    body: SearchTextRequest;
  }
  const fetchCalls: FetchCall[] = [];

  const responses: Response[] = [
    makeJsonResponse({
      places: [
        {
          displayName: { text: 'Viewport City' },
          viewport: {
            low: { latitude: 40.1, longitude: -8.5 },
            high: { latitude: 40.4, longitude: -8.1 },
          },
        },
      ],
    }),
    makeJsonResponse({
      places: [
        {},
        {
          id: 'skip-1',
          displayName: { text: 'Low Rated' },
          rating: 4.2,
          userRatingCount: 150,
        },
        {
          id: 'save-1',
          displayName: { text: 'Café Prime' },
          rating: 4.8,
          userRatingCount: 180,
        },
      ],
      nextPageToken: 'token-1',
    }),
    makeJsonResponse({
      places: [
        {
          id: 'save-2',
          displayName: { text: 'Café Secundo' },
          rating: 4.9,
          userRatingCount: 220,
        },
      ],
    }),
  ];

  const fetchStub: FetchLike = async (input, init) => {
    const body = init?.body ? (JSON.parse(init.body as string) as SearchTextRequest) : undefined;
    fetchCalls.push({ url: String(input), body: body! });
    const response = responses.shift();
    if (!response) {
      throw new Error('Unexpected fetch call');
    }
    return response;
  };

  await runCrawler({
    argv: [
      '--apiKey',
      'demo-key',
      '--query',
      'Best cafés',
      '--location',
      'Viewport City',
      '--minRating',
      '4.7',
      '--minReviews',
      '150',
      '--type',
      'cafe',
      '--language',
      'pt',
      '--region',
      'PT',
    ],
    env: {},
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    },
  });

  assert.strictEqual(saved.length, 2);
  assert.deepStrictEqual(saved[0]?.place_id, 'save-1');
  assert.deepStrictEqual(saved[1]?.place_id, 'save-2');
  assert.deepStrictEqual(sleepCalls, [1500]);

  assert.strictEqual(fetchCalls.length, 3);
  assert.ok(fetchCalls[0]!.url.includes('places:searchText'));
  assert.strictEqual(fetchCalls[1]!.body.textQuery, 'Best cafés');
  assert.strictEqual(fetchCalls[1]!.body.locationRestriction?.rectangle.low.latitude, 40.1);
  assert.strictEqual(fetchCalls[1]!.body.minRating, 4.5);
  assert.strictEqual(fetchCalls[2]!.body.pageToken, 'token-1');

  assert.ok(logs.some((entry) => entry.includes('Saving Café Prime')));
  assert.ok(logs.some((entry) => entry.includes('No more results. Crawl finished.')));
});

test('runCrawler warns when location bounds are unavailable and respects maxPages', async () => {
  const warns: string[] = [];
  const logs: string[] = [];
  const logger: Logger = {
    log: (...args) => logs.push(args.join(' ')),
    warn: (...args) => warns.push(args.join(' ')),
    error: () => {},
  };

  const responses: Response[] = [
    makeJsonResponse({ places: [] }),
    makeJsonResponse({ places: [], nextPageToken: 'token-2' }),
  ];

  const fetchStub: FetchLike = async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fetch call');
    return response;
  };

  await runCrawler({
    argv: ['--apiKey', 'key', '--location', 'Unknown', '--query', 'Fallback', '--maxPages', '1'],
    env: {},
    deps: {
      fetch: fetchStub,
      upsertPlace: () => {
        throw new Error('Should not save');
      },
      console: logger,
      sleep: async () => {
        throw new Error('Should not sleep when breaking early');
      },
    },
  });

  assert.ok(warns.some((entry) => entry.includes('Continuing without a location restriction.')));
  assert.ok(logs.some((entry) => entry.includes('Reached max pages limit. Stopping crawl.')));
});

test('runCrawler logs API failures and stops pagination', async () => {
  const errors: string[] = [];
  const logger: Logger = {
    log: () => {},
    warn: () => {},
    error: (...args) => errors.push(args.join(' ')),
  };

  const responses: Array<Response | string> = [
    makeJsonResponse({
      places: [
        {
          id: 'keep-going',
          displayName: { text: 'First Place' },
          rating: 5,
          userRatingCount: 200,
        },
      ],
      nextPageToken: 'token-3',
    }),
    'network-down',
  ];

  const fetchStub: FetchLike = async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fetch call');
    if (typeof response === 'string') {
      throw response;
    }
    return response;
  };

  const saved: PlaceUpsertInput[] = [];

  await runCrawler({
    argv: ['--apiKey', 'key', '--query', 'Resilient'],
    env: {},
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      sleep: async () => {},
    },
  });

  assert.strictEqual(saved.length, 1);
  assert.ok(errors.some((entry) => entry.includes('Error fetching places: network-down')));
});

test('runCrawler reports detailed API errors when fetch succeeds with error payloads', async () => {
  const errors: string[] = [];
  const logger: Logger = {
    log: () => {},
    warn: () => {},
    error: (...args) => errors.push(args.join(' ')),
  };

  const responses: Response[] = [
    makeJsonResponse({
      places: [
        {
          id: 'keep-going',
          displayName: { text: 'First Place' },
          rating: 5,
          userRatingCount: 200,
        },
      ],
      nextPageToken: 'token-err',
    }),
    makeJsonResponse({ error: 'fail' }, { ok: false, status: 500, text: 'fail' }),
  ];

  const fetchStub: FetchLike = async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fetch call');
    return response;
  };

  const saved: PlaceUpsertInput[] = [];

  await runCrawler({
    argv: ['--apiKey', 'key', '--query', 'Resilient'],
    env: {},
    deps: {
      fetch: fetchStub,
      upsertPlace: (place) => saved.push(place),
      console: logger,
      sleep: async () => {},
    },
  });

  assert.strictEqual(saved.length, 1);
  assert.ok(errors.some((entry) => entry.includes('Error fetching places: Places API error (500): fail')));
});

test('runCrawler rejects when API key is missing', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--query', 'Coffee'],
      env: {},
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Missing Google Maps API key/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler rejects when query is not provided', async () => {
  await assert.rejects(
    runCrawler({
      argv: ['--apiKey', 'key'],
      env: {},
      deps: {
        fetch: async () => {
          throw new Error('should not fetch');
        },
        upsertPlace: () => {
          throw new Error('should not save');
        },
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CrawlerConfigError);
      assert.ok(/Missing query/.test((error as Error).message));
      return true;
    },
  );
});

test('runCrawler derives a default query when only location is provided', async () => {
  const requests: SearchTextRequest[] = [];
  const fetchStub: FetchLike = async (input, init) => {
    const body = init?.body ? (JSON.parse(init.body as string) as SearchTextRequest) : undefined;
    if (body) {
      requests.push(body);
    }
    if (requests.length === 1) {
      return makeJsonResponse({ places: [] });
    }
    if (requests.length === 2) {
      return makeJsonResponse({ places: [] });
    }
    throw new Error('Unexpected fetch call');
  };

  const logger: Logger = {
    log: () => {},
    warn: () => {},
    error: () => {},
  };

  await runCrawler({
    argv: ['--apiKey', 'key', '--location', 'Berlin'],
    env: {},
    deps: {
      fetch: fetchStub,
      upsertPlace: () => {},
      console: logger,
      sleep: async () => {},
    },
  });

  assert.strictEqual(requests[0]?.textQuery, 'Berlin');
  assert.strictEqual(requests[1]?.textQuery, 'best places in Berlin');
});

test('runCrawler uses default logger and sleep when optional deps are omitted', async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const timerValues: Array<number | undefined> = [];
  (globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((callback: (...args: unknown[]) => void, ms?: number) => {
    timerValues.push(ms);
    callback();
    return 0 as unknown as NodeJS.Timeout;
  }) as typeof setTimeout;

  try {
    const responses: Response[] = [
      makeJsonResponse({
        places: [
          {
            id: 'default-1',
            displayName: { text: 'Fallback Place' },
            rating: 4.9,
            userRatingCount: 120,
          },
          {
            id: 'default-2',
            displayName: { text: 'Fallback Zero' },
          },
        ],
        nextPageToken: 'next-default',
      }),
      makeJsonResponse({}),
    ];

    const fetchStub: FetchLike = async () => {
      const response = responses.shift();
      if (!response) throw new Error('Unexpected fetch call');
      return response;
    };

    const saved: PlaceUpsertInput[] = [];

    await runCrawler({
      argv: ['--apiKey', 'key', '--query', 'Fallback Run', '--minRating', 'invalid', '--minReviews', 'NaN'],
      env: {},
      deps: {
        fetch: fetchStub,
        upsertPlace: (place) => saved.push(place),
      },
    });

    assert.deepStrictEqual(
      saved.map((place) => ({ id: place.place_id, rating: place.rating, reviews: place.user_ratings_total })),
      [
        { id: 'default-1', rating: 4.9, reviews: 120 },
        { id: 'default-2', rating: 0, reviews: 0 },
      ],
    );
    assert.deepStrictEqual(timerValues, [1500]);
  } finally {
    (globalThis as { setTimeout: typeof setTimeout }).setTimeout = originalSetTimeout;
  }
});

const originalArgv = process.argv.slice();
const originalExit = process.exit;
const originalConsoleError = console.error;

afterEach(() => {
  process.argv = originalArgv.slice();
  process.exit = originalExit;
  console.error = originalConsoleError;
  if (originalApiKey === undefined) {
    delete process.env.GOOGLE_MAPS_API_KEY;
  } else {
    process.env.GOOGLE_MAPS_API_KEY = originalApiKey;
  }
});

test('CLI runner executes the default factory when invoked as a script', async () => {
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
  process.argv = [process.argv[0]!, cliPath];
  const moduleUrl = new URL('./crawl.js?cli-default', import.meta.url);

  await import(moduleUrl.href);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('Missing Google Maps API key')));
});

test('CLI runner surfaces configuration errors without crashing tests', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  const configError = new CrawlerConfigError('config problem');

  const factory: RunnerFactory = async () => {
    throw configError;
  };

  await runCrawlerCli(factory);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('config problem')));
});

test('CLI runner resolves successfully without forcing process exit', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  let executed = false;
  const factory: RunnerFactory = async () => {
    executed = true;
  };

  await runCrawlerCli(factory);

  assert.strictEqual(executed, true);
  assert.deepStrictEqual(exitCodes, []);
  assert.deepStrictEqual(errors, []);
});

test('CLI runner reports unexpected failures and exits with code 1', async () => {
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  };

  const exitCodes: number[] = [];
  process.exit = (((code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  }) as unknown) as typeof process.exit;

  const factory: RunnerFactory = async () => {
    throw new Error('boom');
  };

  await runCrawlerCli(factory);

  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(errors.some((entry) => entry.includes('Crawl failed:')));
  assert.ok(errors.some((entry) => entry.includes('Error: boom')));
});
