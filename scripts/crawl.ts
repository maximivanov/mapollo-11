#!/usr/bin/env node
import 'dotenv/config';
import { Client, type TextSearchRequest } from '@googlemaps/google-maps-services-js';
import { upsertPlace } from '../src/placesRepository.js';

type RawArgValue = string | boolean;
type RawArgs = Record<string, RawArgValue>;

const client = new Client({});

function parseArgs(argv: readonly string[]): RawArgs {
  const args: RawArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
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

const getStringArg = (value: RawArgValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

const args = parseArgs(process.argv.slice(2));

const apiKeyFromArgs = getStringArg(args.apiKey) ?? process.env.GOOGLE_MAPS_API_KEY;
let query = getStringArg(args.query);
const location = getStringArg(args.location) ?? getStringArg(args.city);
if (!query && location) {
  query = `best places in ${location}`;
}

const parsedMinRating = Number.parseFloat(getStringArg(args.minRating) ?? '0');
const minRating = Number.isFinite(parsedMinRating) ? parsedMinRating : 0;
const parsedMinReviews = Number.parseInt(getStringArg(args.minReviews) ?? '0', 10);
const minReviews = Number.isFinite(parsedMinReviews) ? parsedMinReviews : 0;
const type = getStringArg(args.type);
const language = getStringArg(args.language);
const region = getStringArg(args.region);
const maxPagesArg = getStringArg(args.maxPages);
const parsedMaxPages = maxPagesArg ? Number.parseInt(maxPagesArg, 10) : undefined;
const maxPages = parsedMaxPages && Number.isFinite(parsedMaxPages) ? parsedMaxPages : undefined;

if (!apiKeyFromArgs) {
  console.error('Missing Google Maps API key. Provide via --apiKey or GOOGLE_MAPS_API_KEY env var.');
  process.exit(1);
}
const apiKey = apiKeyFromArgs;

if (!query) {
  console.error('Missing query. Provide using --query "best places in Lisbon" or --location "Lisbon".');
  process.exit(1);
}
const searchQuery = query!;

console.log('Starting Mapollo 11 crawl');
console.log(`Query: ${searchQuery}`);
console.log(`Min rating: ${minRating}`);
console.log(`Min reviews: ${minReviews}`);
if (type) console.log(`Type filter: ${type}`);
if (region) console.log(`Region bias: ${region}`);
if (language) console.log(`Language: ${language}`);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function crawl(): Promise<void> {
  let page = 0;
  let nextPageToken: string | undefined;
  let totalProcessed = 0;
  let totalSaved = 0;

  do {
    if (nextPageToken) {
      await sleep(2000);
    }

    const params: TextSearchRequest['params'] = {
      key: apiKey,
      query: searchQuery,
    };

    if (nextPageToken) {
      params.pagetoken = nextPageToken;
    }
    if (type) {
      params.type = type as TextSearchRequest['params']['type'];
    }
    if (language) {
      params.language = language as TextSearchRequest['params']['language'];
    }
    if (region) {
      params.region = region;
    }

    try {
      const response = await client.textSearch({ params });
      const { results, next_page_token: newNextPageToken } = response.data;
      page += 1;
      console.log(`\nProcessing page ${page} (${results.length} results)`);
      for (const place of results) {
        totalProcessed += 1;
        const placeId = place.place_id;
        const placeName = place.name;
        if (!placeId || !placeName) {
          console.log('- Skipping place without id or name');
          continue;
        }
        const placeRating = place.rating ?? 0;
        const totalReviews = place.user_ratings_total ?? 0;
        if (placeRating < minRating || totalReviews < minReviews) {
          console.log(`- Skipping ${placeName} (rating ${placeRating}, reviews ${totalReviews})`);
          continue;
        }
        totalSaved += 1;
        console.log(`+ Saving ${placeName} (rating ${placeRating}, reviews ${totalReviews})`);
        upsertPlace({
          place_id: placeId,
          name: placeName,
          user_ratings_total: totalReviews,
          rating: placeRating,
          url: `https://www.google.com/maps/place/?q=place_id:${placeId}`,
        });
      }

      nextPageToken = newNextPageToken ?? undefined;

      if (maxPages && page >= maxPages) {
        console.log('Reached max pages limit. Stopping crawl.');
        break;
      }

      if (!nextPageToken) {
        console.log('No more results. Crawl finished.');
      }
    } catch (error) {
      const maybeAxiosError = error as { response?: { data?: unknown } };
      const responseData = maybeAxiosError?.response?.data;
      const message = error instanceof Error ? error.message : String(error);
      console.error('Error fetching places:', responseData ?? message);
      break;
    }
  } while (nextPageToken);

  console.log(`\nProcessed ${totalProcessed} places.`);
  console.log(`Saved ${totalSaved} places that met your criteria.`);
}

crawl();
