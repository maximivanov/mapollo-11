import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { listPlaces, updateStatus, updateComment } from './placesRepository.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.resolve(__dirname, '..', 'public')));

app.get('/api/places', (req, res) => {
  const { sortBy, sortOrder } = req.query;
  try {
    const places = listPlaces({ sortBy, sortOrder });
    res.json({ places });
  } catch (error) {
    console.error('Failed to list places', error);
    res.status(500).json({ error: 'Failed to list places' });
  }
});

app.patch('/api/places/:placeId/status', (req, res) => {
  const { placeId } = req.params;
  const { my_status: myStatus } = req.body;
  if (!myStatus) {
    return res.status(400).json({ error: 'my_status is required' });
  }
  try {
    updateStatus(placeId, myStatus);
    res.json({ success: true });
  } catch (error) {
    console.error('Failed to update status', error);
    res.status(500).json({ error: 'Failed to update status' });
  }
});

app.patch('/api/places/:placeId/comment', (req, res) => {
  const { placeId } = req.params;
  const { my_comment: myComment } = req.body;
  try {
    updateComment(placeId, myComment ?? null);
    res.json({ success: true });
  } catch (error) {
    console.error('Failed to update comment', error);
    res.status(500).json({ error: 'Failed to update comment' });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.resolve(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Mapollo 11 web server running on http://localhost:${PORT}`);
});
