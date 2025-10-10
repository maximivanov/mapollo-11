import type { Statement } from 'better-sqlite3';
import db from './db.js';

const SORTABLE_COLUMNS = ['name', 'user_ratings_total', 'rating', 'created_at', 'updated_at'] as const;

export type SortableColumn = (typeof SORTABLE_COLUMNS)[number];
export type SortOrder = 'asc' | 'desc';

export interface PlaceRecord {
  place_id: string;
  name: string;
  user_ratings_total: number | null;
  rating: number | null;
  place_type: string | null;
  created_at: string;
  updated_at: string;
  triage_status: string | null;
  triage_comment: string | null;
  url: string | null;
}

export interface PlaceUpsertInput {
  place_id: string;
  name: string;
  place_type: string;
  user_ratings_total?: number | null;
  rating?: number | null;
  url?: string | null;
}

interface UpsertParams {
  place_id: string;
  name: string;
  place_type: string;
  user_ratings_total: number | null;
  rating: number | null;
  url: string | null;
}

interface ListPlacesParams {
  sort_by: SortableColumn;
  sort_order: SortOrder;
}

interface UpdateStatusParams {
  place_id: string;
  triage_status: string;
}

interface UpdateCommentParams {
  place_id: string;
  triage_comment: string | null;
}

const upsertPlaceStmt: Statement<UpsertParams> = db.prepare(`
  INSERT INTO places (
    place_id,
    name,
    place_type,
    user_ratings_total,
    rating,
    url,
    updated_at
  ) VALUES (
    @place_id,
    @name,
    @place_type,
    @user_ratings_total,
    @rating,
    @url,
    datetime('now')
  )
  ON CONFLICT(place_id) DO UPDATE SET
    name = excluded.name,
    place_type = excluded.place_type,
    user_ratings_total = excluded.user_ratings_total,
    rating = excluded.rating,
    url = excluded.url,
    updated_at = datetime('now');
`);

const listPlacesStmt: Statement<ListPlacesParams, PlaceRecord> = db.prepare(`
  SELECT place_id, name, place_type, user_ratings_total, rating, created_at, updated_at, triage_status, triage_comment, url
  FROM places
  ORDER BY CASE WHEN @sort_by = 'name' AND @sort_order = 'asc' THEN name END ASC,
           CASE WHEN @sort_by = 'name' AND @sort_order = 'desc' THEN name END DESC,
           CASE WHEN @sort_by = 'user_ratings_total' AND @sort_order = 'asc' THEN user_ratings_total END ASC,
           CASE WHEN @sort_by = 'user_ratings_total' AND @sort_order = 'desc' THEN user_ratings_total END DESC,
           CASE WHEN @sort_by = 'rating' AND @sort_order = 'asc' THEN rating END ASC,
           CASE WHEN @sort_by = 'rating' AND @sort_order = 'desc' THEN rating END DESC,
           CASE WHEN @sort_by = 'created_at' AND @sort_order = 'asc' THEN created_at END ASC,
           CASE WHEN @sort_by = 'created_at' AND @sort_order = 'desc' THEN created_at END DESC,
           CASE WHEN @sort_by = 'updated_at' AND @sort_order = 'asc' THEN updated_at END ASC,
           CASE WHEN @sort_by = 'updated_at' AND @sort_order = 'desc' THEN updated_at END DESC,
           created_at DESC
`);

const updateStatusStmt: Statement<UpdateStatusParams> = db.prepare(`
  UPDATE places SET triage_status = @triage_status, updated_at = datetime('now') WHERE place_id = @place_id
`);

const updateCommentStmt: Statement<UpdateCommentParams> = db.prepare(`
  UPDATE places SET triage_comment = @triage_comment, updated_at = datetime('now') WHERE place_id = @place_id
`);

export interface ListPlacesOptions {
  sortBy?: string;
  sortOrder?: string;
}

const validSortColumns = new Set<string>(SORTABLE_COLUMNS);

const isSortableColumn = (value: unknown): value is SortableColumn =>
  typeof value === 'string' && validSortColumns.has(value);

const isSortOrder = (value: unknown): value is SortOrder => value === 'asc' || value === 'desc';

export function upsertPlace(place: PlaceUpsertInput): void {
  const payload: UpsertParams = {
    place_id: place.place_id,
    name: place.name,
    place_type: place.place_type,
    user_ratings_total: place.user_ratings_total ?? null,
    rating: place.rating ?? null,
    url: place.url ?? null,
  };
  upsertPlaceStmt.run(payload);
}

export function listPlaces({ sortBy = 'created_at', sortOrder = 'desc' }: ListPlacesOptions = {}): PlaceRecord[] {
  const sortColumn: SortableColumn = isSortableColumn(sortBy) ? sortBy : 'created_at';
  const order: SortOrder = isSortOrder(sortOrder) ? sortOrder : 'desc';
  return listPlacesStmt.all({ sort_by: sortColumn, sort_order: order });
}

export function updateStatus(placeId: string, status: string): boolean {
  const result = updateStatusStmt.run({ place_id: placeId, triage_status: status });
  return result.changes > 0;
}

export function updateComment(placeId: string, comment: string | null): boolean {
  const result = updateCommentStmt.run({ place_id: placeId, triage_comment: comment });
  return result.changes > 0;
}
