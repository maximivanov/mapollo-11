#!/usr/bin/env node
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { upsertPlace } from '../src/placesRepository.js';
import type { PlaceUpsertInput } from '../src/placesRepository.js';

type RawArgValue = string | boolean;
export type RawArgs = Record<string, RawArgValue>;

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface Viewport {
  low?: LatLng;
  high?: LatLng;
}

export interface DisplayName {
  text?: string;
}

export interface LocationRestriction {
  rectangle: {
    low: LatLng;
    high: LatLng;
  };
}

export interface PlaceResult {
  id?: string;
  displayName?: DisplayName;
  rating?: number;
  userRatingCount?: number;
  location?: LatLng;
  viewport?: Viewport;
}

export interface SearchTextRequest {
  textQuery: string;
  pageSize?: number;
  pageToken?: string;
  minRating?: number;
  languageCode?: string;
  regionCode?: string;
  includedType?: string;
  locationRestriction?: LocationRestriction;
}

export interface SearchTextResponse {
  places?: PlaceResult[];
  nextPageToken?: string;
}

export class CrawlerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrawlerConfigError';
  }
}

export const isCrawlerConfigError = (error: unknown): error is CrawlerConfigError =>
  error instanceof CrawlerConfigError;

export function parseArgs(argv: readonly string[]): RawArgs {
  const args: RawArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      continue;
    }

    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

export const getStringArg = (value: RawArgValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

export const toHalfStep = (value: number): number => Math.floor(value * 2) / 2;

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface Logger {
  log: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export type CallPlacesApi = (
  request: SearchTextRequest,
  fieldMask: string,
) => Promise<SearchTextResponse>;

export type UpsertPlaceFn = (place: PlaceUpsertInput) => void;

export interface CrawlDeps {
  fetch: FetchLike;
  upsertPlace: UpsertPlaceFn;
  console?: Logger;
  sleep?: (ms: number) => Promise<void>;
}

export interface RunCrawlerParams {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  deps: CrawlDeps;
}

const SEARCH_TEXT_ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function callPlacesApi(
  fetchFn: FetchLike,
  apiKey: string,
  request: SearchTextRequest,
  fieldMask: string,
): Promise<SearchTextResponse> {
  const response = await fetchFn(`${SEARCH_TEXT_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-FieldMask': fieldMask,
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Places API error (${response.status}): ${errorText}`);
  }

  return (await response.json()) as SearchTextResponse;
}

export async function resolveLocationRestriction(
  callApi: CallPlacesApi,
  locationName: string,
  logger: Logger,
): Promise<LocationRestriction | undefined> {
  logger.log(`Resolving bounds for location: ${locationName}`);
  try {
    const response = await callApi(
      {
        textQuery: locationName,
        pageSize: 1,
      },
      'places.displayName,places.location,places.viewport',
    );

    const place = response.places?.[0];
    if (!place) {
      logger.warn(`No places found for location "${locationName}".`);
      return undefined;
    }

    const viewport = place.viewport as Viewport | undefined;
    const low = viewport?.low;
    const high = viewport?.high;
    if (
      low?.latitude != null &&
      low.longitude != null &&
      high?.latitude != null &&
      high.longitude != null
    ) {
      const displayName = place.displayName?.text ?? locationName;
      logger.log(
        `Using viewport for ${displayName}: low=(${low.latitude.toFixed(4)}, ${low.longitude.toFixed(4)}), high=(${high.latitude.toFixed(4)}, ${high.longitude.toFixed(4)})`,
      );
      return {
        rectangle: {
          low: { latitude: low.latitude, longitude: low.longitude },
          high: { latitude: high.latitude, longitude: high.longitude },
        },
      };
    }

    const point = place.location;
    if (point?.latitude != null && point.longitude != null) {
      const displayName = place.displayName?.text ?? locationName;
      logger.log(
        `Using point location for ${displayName}: (${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)})`,
      );
      return {
        rectangle: {
          low: { latitude: point.latitude, longitude: point.longitude },
          high: { latitude: point.latitude, longitude: point.longitude },
        },
      };
    }

    logger.warn(`No viewport or location found for "${locationName}".`);
    return undefined;
  } catch (error) {
    logger.error(`Failed to resolve location "${locationName}":`, error);
    return undefined;
  }
}

export async function runCrawler({ argv, env, deps }: RunCrawlerParams): Promise<void> {
  const args = parseArgs(argv);
  const getArg = (key: string) => getStringArg(args[key]);

  const apiKeyFromArgs = getArg('apiKey');
  const apiKey = apiKeyFromArgs ?? env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    throw new CrawlerConfigError(
      'Missing Google Maps API key. Provide via --apiKey or GOOGLE_MAPS_API_KEY env var.',
    );
  }

  let query = getArg('query');
  const location = getArg('location') ?? getArg('city');
  if (!query && location) {
    query = `best places in ${location}`;
  }

  if (!query) {
    throw new CrawlerConfigError(
      'Missing query. Provide using --query "best places in Lisbon" or --location "Lisbon".',
    );
  }
  const searchQuery = query;

  const parsedMinRating = Number.parseFloat(getArg('minRating') ?? '0');
  const minRating = Number.isFinite(parsedMinRating) ? parsedMinRating : 0;
  const parsedMinReviews = Number.parseInt(getArg('minReviews') ?? '0', 10);
  const minReviews = Number.isFinite(parsedMinReviews) ? parsedMinReviews : 0;
  const type = getArg('type');
  const language = getArg('language');
  const region = getArg('region');
  const maxPagesArg = getArg('maxPages');
  const parsedMaxPages = maxPagesArg ? Number.parseInt(maxPagesArg, 10) : undefined;
  const maxPages = parsedMaxPages && Number.isFinite(parsedMaxPages) ? parsedMaxPages : undefined;

  const { fetch: fetchFn, upsertPlace: upsert, console: providedLogger, sleep: providedSleep } = deps;
  const logger = providedLogger ?? console;
  const sleepFn = providedSleep ?? defaultSleep;

  logger.log('Starting Mapollo 11 crawl');
  logger.log(`Query: ${searchQuery}`);
  logger.log(`Min rating: ${minRating}`);
  logger.log(`Min reviews: ${minReviews}`);
  if (type) logger.log(`Type filter: ${type}`);
  if (region) logger.log(`Region bias: ${region}`);
  if (language) logger.log(`Language: ${language}`);

  const serverMinRating = Math.max(0, Math.min(5, toHalfStep(minRating)));
  if (serverMinRating > 0) {
    logger.log(`Server-side min rating: ${serverMinRating.toFixed(1)}`);
  }

  const responseFieldMask =
    'places.id,places.displayName,places.rating,places.userRatingCount,nextPageToken';

  const callApi: CallPlacesApi = (request, fieldMask) =>
    callPlacesApi(fetchFn, apiKey, request, fieldMask);

  const locationRestriction = location
    ? await resolveLocationRestriction(callApi, location, logger)
    : undefined;
  if (location && !locationRestriction) {
    logger.warn('Continuing without a location restriction.');
  }

  const baseRequest: SearchTextRequest = {
    textQuery: searchQuery,
    pageSize: 20,
  };

  if (serverMinRating > 0) {
    baseRequest.minRating = serverMinRating;
  }
  if (language) {
    baseRequest.languageCode = language;
  }
  if (region) {
    baseRequest.regionCode = region;
  }
  if (type) {
    baseRequest.includedType = type;
  }
  if (locationRestriction) {
    baseRequest.locationRestriction = locationRestriction;
  }

  let page = 0;
  let nextPageToken: string | undefined;
  let totalProcessed = 0;
  let totalSaved = 0;

  do {
    if (nextPageToken) {
      await sleepFn(1500);
    }

    const request: SearchTextRequest = { ...baseRequest };
    if (nextPageToken) {
      request.pageToken = nextPageToken;
    }

    try {
      const response = await callApi(request, responseFieldMask);

      const places = response.places ?? [];
      page += 1;
      logger.log(`\nProcessing page ${page} (${places.length} results)`);

      for (const place of places) {
        totalProcessed += 1;
        const placeId = place.id;
        const placeName = place.displayName?.text;
        if (!placeId || !placeName) {
          logger.log('- Skipping place without id or name');
          continue;
        }

        const placeRating = place.rating ?? 0;
        const totalReviews = place.userRatingCount ?? 0;
        if (placeRating < minRating || totalReviews < minReviews) {
          logger.log(`- Skipping ${placeName} (rating ${placeRating}, reviews ${totalReviews})`);
          continue;
        }

        totalSaved += 1;
        logger.log(`+ Saving ${placeName} (rating ${placeRating}, reviews ${totalReviews})`);
        upsert({
          place_id: placeId,
          name: placeName,
          user_ratings_total: totalReviews,
          rating: placeRating,
          url: `https://www.google.com/maps/place/?q=place_id:${placeId}`,
        });
      }

      nextPageToken = response.nextPageToken ?? undefined;

      if (maxPages && page >= maxPages) {
        logger.log('Reached max pages limit. Stopping crawl.');
        break;
      }

      if (!nextPageToken) {
        logger.log('No more results. Crawl finished.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Error fetching places:', message);
      break;
    }
  } while (nextPageToken);

  logger.log(`\nProcessed ${totalProcessed} places.`);
  logger.log(`Saved ${totalSaved} places that met your criteria.`);
}

const cliUrl = new URL(import.meta.url);
cliUrl.search = '';
cliUrl.hash = '';
const cliPath = fileURLToPath(cliUrl);

const invokedAsScript =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === cliPath;

export type RunnerFactory = () => Promise<void>;

const defaultFactory: RunnerFactory = () =>
  runCrawler({
    argv: process.argv.slice(2),
    env: process.env,
    deps: {
      fetch: globalThis.fetch.bind(globalThis),
      upsertPlace,
      console,
      sleep: defaultSleep,
    },
  });

export const runCrawlerCli = async (factory: RunnerFactory = defaultFactory): Promise<void> => {
  try {
    await factory();
  } catch (error) {
    if (isCrawlerConfigError(error)) {
      console.error(error.message);
    } else {
      console.error('Crawl failed:', error);
    }
    process.exit(1);
  }
};

if (invokedAsScript) {
  void runCrawlerCli();
}
