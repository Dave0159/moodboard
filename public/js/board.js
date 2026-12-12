'use strict';

const token = window.location.pathname.split('/').filter(Boolean)[1] || '';

const loadingEl = document.getElementById('loading');
const notFoundEl = document.getElementById('not-found');
const boardEl = document.getElementById('board');
const titleEl = document.getElementById('board-title');
const modeEl = document.getElementById('board-mode');
const hintEl = document.getElementById('board-hint');
const canvasEl = document.getElementById('canvas');
const editorEl = document.getElementById('editor');
const statusEl = document.getElementById('editor-status');
const imageForm = document.getElementById('image-form');
const fontForm = document.getElementById('font-form');
const deleteButton = document.getElementById('delete-board');
const downloadLink = document.getElementById('download-zip');

// Ukuran dan jarak cadangan untuk item yang belum punya posisi sendiri.
const TILE_WIDTH = 220;
const TILE_HEIGHT = 160;
const ITEM_GAP = 40;
const PADDING = 20;

let currentBoard = null;

function setStatus(message, isError) {
  statusEl.textContent = message;
  statusEl.classList.toggle('is-error', Boolean(isError));
}

function showNotFound() {
  loadingEl.hidden = true;
  boardEl.hidden = true;
  notFoundEl.hidden = false;
}

function renderImageItem(item) {
  const img = document.createElement('img');
  img.src = item.image_url;
  img.alt = 'Gambar di board';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';

  const imageWrap = document.createElement('div');
  imageWrap.className = 'item-image';
  imageWrap.append(img);

  const card = document.createElement('article');
  card.className = 'item';
  card.append(imageWrap);

  if (currentBoard && currentBoard.share_mode === 'edit') {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'item-remove';
    remove.textContent = 'Hapus';
    remove.setAttribute('aria-label', 'Hapus gambar ini');
    remove.addEventListener('click', () => deleteItem(item, remove));
    card.append(remove);
  }

  const palette = Array.isArray(item.palette) ? item.palette : [];
  if (palette.length > 0) {
    const bar = document.createElement('div');
    bar.className = 'palette';
    for (const color of palette) {
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = color.hex_color;
      swatch.title = color.hex_color;
      bar.append(swatch);
    }
    card.append(bar);
  }

  return card;
}

function renderFontItem(item) {
  const font = item.font || {};
  const name = font.font_name || 'Font';

  const sample = document.createElement('p');
  sample.className = 'font-sample';
  sample.textContent = font.sample_text || 'Contoh teks';
  sample.style.fontFamily = `"${name}", "Segoe UI", Arial, sans-serif`;

  const label = document.createElement('p');
  label.className = 'font-name';
  label.textContent = name;

  const card = document.createElement('article');
  card.className = 'item item-font';
  card.append(sample, label);
  return card;
}

function renderCanvas(items) {
  canvasEl.textContent = '';

  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'canvas-empty';
    empty.textContent = 'Board ini masih kosong.';
    canvasEl.append(empty);
    canvasEl.style.height = '240px';
    return;
  }

  let bottom = 0;
  // Item tanpa posisi sendiri disusun berderet dan dibuat turun baris bila
  // tidak muat lagi di lebar kanvas.
  const available = Math.max(TILE_WIDTH, canvasEl.clientWidth - PADDING * 2);
  let cursorX = 0;
  let rowY = 0;
  let rowHeight = 0;

  items.forEach((item) => {
    const hasPosition = item.pos_x !== 0 || item.pos_y !== 0;
    const width = item.width > 0 ? item.width : TILE_WIDTH;
    const height = item.height > 0 ? item.height : TILE_HEIGHT;

    let x = item.pos_x;
    let y = item.pos_y;

    if (!hasPosition) {
      if (cursorX > 0 && cursorX + width > available) {
        cursorX = 0;
        rowY += rowHeight + ITEM_GAP;
        rowHeight = 0;
      }
      x = cursorX;
      y = rowY;
      cursorX = x + width + ITEM_GAP;
      rowHeight = Math.max(rowHeight, height);
    }

    const card = item.type === 'font' ? renderFontItem(item) : renderImageItem(item);
    card.style.left = `${PADDING + x}px`;
    card.style.top = `${PADDING + y}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;

    bottom = Math.max(bottom, y + height);
    canvasEl.append(card);
  });

  canvasEl.style.height = `${bottom + PADDING * 2}px`;
}

function renderBoard(data) {
  currentBoard = data.board;

  titleEl.textContent = data.board.title || 'Board Tanpa Judul';
  document.title = `${titleEl.textContent} — Moodboard`;

  const canEdit = data.board.share_mode === 'edit';
  modeEl.textContent = canEdit ? 'Mode edit' : 'Mode lihat';
  modeEl.classList.toggle('badge-edit', canEdit);
  hintEl.textContent = canEdit
    ? 'Kamu bisa menambah item. Perubahan langsung tersimpan.'
    : 'Board ini hanya bisa dilihat. Pemilik board tidak membuka mode edit.';

  editorEl.hidden = !canEdit;

  downloadLink.href = `/api/boards/${encodeURIComponent(token)}/zip`;
  downloadLink.hidden = false;

  loadingEl.hidden = true;
  notFoundEl.hidden = true;
  boardEl.hidden = false;

  // Kanvas harus tampil dulu supaya lebarnya bisa diukur untuk menyusun item.
  renderCanvas(data.items || []);
}

async function loadBoard() {
  try {
    const response = await fetch(`/api/boards/${encodeURIComponent(token)}`);
    if (response.status === 404) {
      showNotFound();
      return;
    }
    if (!response.ok) {
      throw new Error('Board gagal dimuat');
    }
    renderBoard(await response.json());
  } catch (error) {
    loadingEl.textContent = 'Board gagal dimuat. Muat ulang halaman ini.';
  }
}

async function sendItem(body) {
  const response = await fetch(`/api/boards/${encodeURIComponent(token)}/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = Array.isArray(data.details) ? ` ${data.details.join('. ')}` : '';
    throw new Error(`${data.error || 'Item gagal disimpan.'}${details}`);
  }
  return data;
}

function numberValue(form, name) {
  const value = Number(form.elements[name].value);
  return Number.isFinite(value) ? value : 0;
}

async function uploadImage(file) {
  const body = new FormData();
  body.append('image', file);

  const response = await fetch(`/api/boards/${encodeURIComponent(token)}/uploads`, {
    method: 'POST',
    body,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Gambar gagal diunggah.');
  }
  return data;
}

async function submitImage(event) {
  event.preventDefault();
  const button = imageForm.querySelector('button');
  button.disabled = true;

  try {
    let imageUrl = imageForm.elements.image_url.value.trim();
    let colors = [];
    let originalSize = null;
    const file = imageForm.elements.image_file.files[0];

    if (file) {
      setStatus('Mengunggah gambar dan mengambil palet…');
      const uploaded = await uploadImage(file);
      imageUrl = uploaded.image_url;
      colors = Array.isArray(uploaded.palette) ? uploaded.palette : [];
      if (uploaded.width > 0 && uploaded.height > 0) {
        originalSize = `${uploaded.width}×${uploaded.height}`;
      }
    }

    if (!imageUrl) {
      throw new Error('Pilih file gambar atau tempel URL gambar.');
    }

    setStatus('Menyimpan gambar…');
    await sendItem({
      type: 'image',
      image_url: imageUrl,
      width: numberValue(imageForm, 'width'),
      height: numberValue(imageForm, 'height'),
      colors,
    });

    imageForm.reset();
    if (originalSize) {
      setStatus(`Gambar ditambahkan (ukuran asli ${originalSize}, dipakai versi kecil).`);
    } else {
      setStatus(colors.length > 0 ? 'Gambar ditambahkan beserta palet otomatis.' : 'Gambar ditambahkan.');
    }
    await loadBoard();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function submitFont(event) {
  event.preventDefault();
  const button = fontForm.querySelector('button');
  button.disabled = true;
  setStatus('Menyimpan font…');

  try {
    await sendItem({
      type: 'font',
      font_name: fontForm.elements.font_name.value.trim(),
      sample_text: fontForm.elements.sample_text.value.trim(),
    });

    fontForm.reset();
    setStatus('Font ditambahkan.');
    await loadBoard();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function deleteItem(item, button) {
  if (!window.confirm('Hapus gambar ini? File gambarnya juga dihapus.')) return;

  button.disabled = true;
  setStatus('Menghapus gambar…');

  try {
    const response = await fetch(
      `/api/boards/${encodeURIComponent(token)}/items/${item.id}`,
      { method: 'DELETE' }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Gambar gagal dihapus.');
    }

    await loadBoard();
    setStatus(data.file_removed ? 'Gambar dan filenya dihapus.' : 'Gambar dihapus dari board.');
  } catch (error) {
    setStatus(error.message, true);
    button.disabled = false;
  }
}

async function deleteBoard() {
  const sure = window.confirm(
    'Hapus board ini beserta semua gambarnya? Tindakan ini tidak bisa dibatalkan.'
  );
  if (!sure) return;

  deleteButton.disabled = true;
  setStatus('Menghapus board…');

  try {
    const response = await fetch(`/api/boards/${encodeURIComponent(token)}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Board gagal dihapus.');
    }

    showNotFound();
  } catch (error) {
    setStatus(error.message, true);
    deleteButton.disabled = false;
  }
}

imageForm.addEventListener('submit', submitImage);
fontForm.addEventListener('submit', submitFont);
deleteButton.addEventListener('click', deleteBoard);

loadBoard();
