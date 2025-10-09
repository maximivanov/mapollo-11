import db from './db.js';

const upsertPlaceStmt = db.prepare(`
  INSERT INTO places (
    place_id,
    name,
    user_ratings_total,
    rating,
    url,
    updated_at
  ) VALUES (
    @place_id,
    @name,
    @user_ratings_total,
    @rating,
    @url,
    datetime('now')
  )
  ON CONFLICT(place_id) DO UPDATE SET
    name = excluded.name,
    user_ratings_total = excluded.user_ratings_total,
    rating = excluded.rating,
    url = excluded.url,
    updated_at = datetime('now');
`);

const listPlacesStmt = db.prepare(`
  SELECT place_id, name, user_ratings_total, rating, created_at, updated_at, my_status, my_comment, url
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

const updateStatusStmt = db.prepare(`
  UPDATE places SET my_status = @my_status, updated_at = datetime('now') WHERE place_id = @place_id
`);

const updateCommentStmt = db.prepare(`
  UPDATE places SET my_comment = @my_comment, updated_at = datetime('now') WHERE place_id = @place_id
`);

export function upsertPlace(place) {
  upsertPlaceStmt.run(place);
}

export function listPlaces({ sortBy = 'created_at', sortOrder = 'desc' } = {}) {
  const validSortColumns = new Set([
    'name',
    'user_ratings_total',
    'rating',
    'created_at',
    'updated_at'
  ]);
  const sortColumn = validSortColumns.has(sortBy) ? sortBy : 'created_at';
  const order = sortOrder === 'asc' ? 'asc' : 'desc';
  return listPlacesStmt.all({ sort_by: sortColumn, sort_order: order });
}

export function updateStatus(placeId, status) {
  updateStatusStmt.run({ place_id: placeId, my_status: status });
}

export function updateComment(placeId, comment) {
  updateCommentStmt.run({ place_id: placeId, my_comment: comment });
}
