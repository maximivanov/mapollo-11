const placesBody = document.getElementById('places-body');
const sortSelect = document.getElementById('sort-select');
const refreshBtn = document.getElementById('refresh-btn');
const commentDialog = document.getElementById('comment-dialog');
const commentText = document.getElementById('comment-text');
const commentForm = document.getElementById('comment-form');
const cancelCommentBtn = document.getElementById('cancel-comment');
const statusTemplate = document.getElementById('status-select-template');

let activeCommentPlaceId = null;

async function fetchPlaces() {
  const [sortBy, sortOrder] = sortSelect.value.split(':');
  const response = await fetch(`/api/places?sortBy=${encodeURIComponent(sortBy)}&sortOrder=${encodeURIComponent(sortOrder)}`);
  if (!response.ok) {
    console.error('Failed to fetch places');
    return [];
  }
  const data = await response.json();
  return data.places ?? [];
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value + 'Z');
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

function createStatusSelect(place) {
  const select = statusTemplate.content.firstElementChild.cloneNode(true);
  select.value = place.triage_status ?? 'to_review';
  select.addEventListener('change', async (event) => {
    const newStatus = event.target.value;
    const res = await fetch(`/api/places/${place.place_id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ triage_status: newStatus }),
    });
    if (!res.ok) {
      alert('Failed to update status');
    }
  });
  return select;
}

function createCommentCell(place) {
  const cell = document.createElement('td');
  const wrapper = document.createElement('div');
  wrapper.className = 'comment-cell';

  const text = document.createElement('div');
  text.className = 'comment-text';
  if (place.triage_comment) {
    text.textContent = place.triage_comment;
  } else {
    text.textContent = 'No comment yet';
    text.classList.add('comment-empty');
  }

  const button = document.createElement('button');
  button.className = 'comment-button';
  button.textContent = place.triage_comment ? 'Edit' : 'Add';
  button.addEventListener('click', () => {
    activeCommentPlaceId = place.place_id;
    commentText.value = place.triage_comment ?? '';
    commentDialog.showModal();
  });

  wrapper.appendChild(text);
  wrapper.appendChild(button);
  cell.appendChild(wrapper);
  return cell;
}

function createUrlCell(url) {
  const cell = document.createElement('td');
  if (url) {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open';
    cell.appendChild(link);
  }
  return cell;
}

async function renderPlaces() {
  const places = await fetchPlaces();
  placesBody.innerHTML = '';
  for (const place of places) {
    const row = document.createElement('tr');

    const nameCell = document.createElement('td');
    nameCell.textContent = place.name;
    row.appendChild(nameCell);

    const reviewsCell = document.createElement('td');
    reviewsCell.textContent = place.user_ratings_total ?? '';
    row.appendChild(reviewsCell);

    const ratingCell = document.createElement('td');
    ratingCell.textContent = typeof place.rating === 'number' ? place.rating.toFixed(1) : '';
    row.appendChild(ratingCell);

    const createdCell = document.createElement('td');
    createdCell.textContent = formatDate(place.created_at);
    row.appendChild(createdCell);

    const updatedCell = document.createElement('td');
    updatedCell.textContent = formatDate(place.updated_at);
    row.appendChild(updatedCell);

    const statusCell = document.createElement('td');
    statusCell.appendChild(createStatusSelect(place));
    row.appendChild(statusCell);

    row.appendChild(createCommentCell(place));
    row.appendChild(createUrlCell(place.url));

    placesBody.appendChild(row);
  }
}

commentForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeCommentPlaceId) return;
  const res = await fetch(`/api/places/${activeCommentPlaceId}/comment`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ triage_comment: commentText.value.trim() || null }),
  });
  if (!res.ok) {
    alert('Failed to save comment');
    return;
  }
  commentDialog.close();
  activeCommentPlaceId = null;
  await renderPlaces();
});

cancelCommentBtn.addEventListener('click', () => {
  commentDialog.close();
  activeCommentPlaceId = null;
});

refreshBtn.addEventListener('click', renderPlaces);
sortSelect.addEventListener('change', renderPlaces);

document.addEventListener('DOMContentLoaded', () => {
  renderPlaces();
});
