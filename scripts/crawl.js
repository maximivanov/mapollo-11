#!/usr/bin/env node
import 'dotenv/config';
import { Client } from '@googlemaps/google-maps-services-js';
import { upsertPlace } from '../src/placesRepository.js';

const client = new Client({});

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const apiKey = args.apiKey || process.env.GOOGLE_MAPS_API_KEY;
let query = args.query;
const location = args.location || args.city;
if (!query && location) {
  query = `best places in ${location}`;
}
const minRating = parseFloat(args.minRating ?? '0');
const minReviews = parseInt(args.minReviews ?? '0', 10);
const type = args.type;
const language = args.language;
const region = args.region;
const maxPages = args.maxPages ? parseInt(args.maxPages, 10) : undefined;

if (!apiKey) {
  console.error('Missing Google Maps API key. Provide via --apiKey or GOOGLE_MAPS_API_KEY env var.');
  process.exit(1);
}

if (!query) {
  console.error('Missing query. Provide using --query "best places in Lisbon" or --location "Lisbon".');
  process.exit(1);
}

console.log('Starting Mapollo 11 crawl');
console.log(`Query: ${query}`);
console.log(`Min rating: ${minRating}`);
console.log(`Min reviews: ${minReviews}`);
if (type) console.log(`Type filter: ${type}`);
if (region) console.log(`Region bias: ${region}`);
if (language) console.log(`Language: ${language}`);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function crawl() {
  let page = 0;
  let nextPageToken = undefined;
  let totalProcessed = 0;
  let totalSaved = 0;

  do {
    if (nextPageToken) {
      await sleep(2000);
    }

    const params = {
      key: apiKey,
      query,
    };

    if (nextPageToken) {
      params.pagetoken = nextPageToken;
    }
    if (type) {
      params.type = type;
    }
    if (language) {
      params.language = language;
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
        const placeRating = place.rating ?? 0;
        const totalReviews = place.user_ratings_total ?? 0;
        if (placeRating < minRating || totalReviews < minReviews) {
          console.log(`- Skipping ${place.name} (rating ${placeRating}, reviews ${totalReviews})`);
          continue;
        }
        totalSaved += 1;
        console.log(`+ Saving ${place.name} (rating ${placeRating}, reviews ${totalReviews})`);
        upsertPlace({
          place_id: place.place_id,
          name: place.name,
          user_ratings_total: totalReviews,
          rating: placeRating,
          url: `https://www.google.com/maps/place/?q=place_id:${place.place_id}`,
        });
      }

      nextPageToken = newNextPageToken;

      if (maxPages && page >= maxPages) {
        console.log('Reached max pages limit. Stopping crawl.');
        break;
      }

      if (!nextPageToken) {
        console.log('No more results. Crawl finished.');
      }
    } catch (error) {
      console.error('Error fetching places:', error.response?.data || error.message);
      break;
    }
  } while (nextPageToken);

  console.log(`\nProcessed ${totalProcessed} places.`);
  console.log(`Saved ${totalSaved} places that met your criteria.`);
}

crawl();
