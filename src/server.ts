import express, { type Request, type Response } from 'express';
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import type { ParsedQs } from 'qs';
import { listPlaces, updateStatus, updateComment } from './placesRepository.js';

const rawPort = Number.parseInt(process.env.PORT ?? '', 10);
const PORT = Number.isNaN(rawPort) ? 3000 : rawPort;

const app = express();
const moduleDir = dirname(fileURLToPath(import.meta.url));
const candidatePublicDirs = [
  join(moduleDir, '../public'),
  join(moduleDir, '../../public'),
  join(process.cwd(), 'public'),
];
const publicDir = candidatePublicDirs.find((dir) => existsSync(dir)) ?? candidatePublicDirs[2];

app.use(express.json());
app.use(express.static(publicDir));

interface PlacesQuery extends ParsedQs {
  sortBy?: string;
  sortOrder?: string;
}

app.get(
  '/api/places',
  (req: Request<unknown, unknown, unknown, PlacesQuery>, res: Response): void => {
    const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined;
    const sortOrder = typeof req.query.sortOrder === 'string' ? req.query.sortOrder : undefined;

    try {
      const places = listPlaces({ sortBy, sortOrder });
      res.json({ places });
    } catch (error) {
      console.error('Failed to list places', error);
      res.status(500).json({ error: 'Failed to list places' });
    }
  }
);

interface UpdateStatusBody {
  triage_status?: string;
}

app.patch<{ placeId: string }, unknown, UpdateStatusBody>(
  '/api/places/:placeId/status',
  (req, res): Response => {
    const { placeId } = req.params;
    const triageStatus = req.body?.triage_status;

    if (typeof triageStatus !== 'string' || triageStatus.trim() === '') {
      return res.status(400).json({ error: 'triage_status is required' });
    }

    try {
      const updated = updateStatus(placeId, triageStatus.trim());
      if (!updated) {
        return res.status(404).json({ error: 'Place not found' });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error('Failed to update status', error);
      return res.status(500).json({ error: 'Failed to update status' });
    }
  }
);

interface UpdateCommentBody {
  triage_comment?: string | null;
}

app.patch<{ placeId: string }, unknown, UpdateCommentBody>(
  '/api/places/:placeId/comment',
  (req, res): Response => {
    const { placeId } = req.params;
    const triageComment = req.body?.triage_comment;

    try {
      const updated = updateComment(placeId, triageComment ?? null);
      if (!updated) {
        return res.status(404).json({ error: 'Place not found' });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error('Failed to update comment', error);
      return res.status(500).json({ error: 'Failed to update comment' });
    }
  }
);

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next();
  }
  res.sendFile(join(publicDir, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Mapollo 11 web server running on http://localhost:${PORT}`);
});
