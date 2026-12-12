'use strict';

const startButton = document.getElementById('start');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const shareInput = document.getElementById('share-url');
const copyButton = document.getElementById('copy');

function setStatus(message, isError) {
  statusEl.textContent = message;
  statusEl.classList.toggle('is-error', Boolean(isError));
}

async function createBoard() {
  startButton.disabled = true;
  setStatus('Membuat board…');

  try {
    const response = await fetch('/api/boards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      throw new Error('Board gagal dibuat');
    }

    const { board } = await response.json();
    const shareUrl = `${window.location.origin}/b/${board.share_token}`;

    shareInput.value = shareUrl;
    resultEl.hidden = false;
    setStatus('Board dibuat.');
    shareInput.select();
  } catch (error) {
    setStatus('Board gagal dibuat. Coba lagi.', true);
  } finally {
    startButton.disabled = false;
  }
}

async function copyShareUrl() {
  const value = shareInput.value;
  if (!value) return;

  try {
    await navigator.clipboard.writeText(value);
    copyButton.textContent = 'Tersalin';
  } catch (error) {
    shareInput.select();
    copyButton.textContent = 'Tekan Ctrl+C';
  }

  setTimeout(() => {
    copyButton.textContent = 'Salin';
  }, 2000);
}

startButton.addEventListener('click', createBoard);
copyButton.addEventListener('click', copyShareUrl);
