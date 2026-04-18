/**
 * SnapCompress — App Logic v2
 *
 * Fixes:
 *  - Much more aggressive compression (Balanced = 60% quality WebP + 2048px cap)
 *  - Live stats bar (total original size → estimated compressed size → % savings)
 *  - Individual file downloads (not ZIP), auto-reset after download
 *  - "Save Copy" downloads individual files; "Replace" also downloads (web limitation)
 *  - Better card animations (smooth, no jank)
 *  - Bottom-sheet modal for before/after
 *  - Android-friendly large touch targets
 */

'use strict';

// ══════════════════════════════════════════════════════
//  STATE
// ══════════════════════════════════════════════════════
const state = {
  images:  [],   // { id, file, name, originalSize, originalUrl, width, height }
  results: [],   // { id, blob, url, size, savings, savingsPct, width, height }
  isCompressing: false,
  saveMode: 'copy',        // 'copy' | 'replace'
  deferredInstall: null,
};

let settings = {
  quality: 0.65,
  format: 'image/webp',
  targetSize: null,
  maxDimension: 2048,
  preset: 'balanced',
};

// Presets — much more aggressive for real-world size reduction
const PRESETS = {
  high:      { quality: 0.82, format: 'image/webp', maxDimension: null,  label: 'High'      },
  balanced:  { quality: 0.62, format: 'image/webp', maxDimension: 2048,  label: 'Balanced'  },
  small:     { quality: 0.45, format: 'image/webp', maxDimension: 1280,  label: 'Small'     },
  instagram: { quality: 0.72, format: 'image/webp', maxDimension: 1080,  label: 'Instagram' },
  whatsapp:  { quality: 0.60, format: 'image/jpeg', maxDimension: 1600,  label: 'WhatsApp'  },
  email:     { quality: 0.55, format: 'image/jpeg', maxDimension: 800,   label: 'Email'     },
};

// Estimated compression ratios (for live stats display before compressing)
const EST_RATIO = {
  high: 0.45, balanced: 0.28, small: 0.18,
  instagram: 0.30, whatsapp: 0.25, email: 0.18, custom: 0.35,
};

// ══════════════════════════════════════════════════════
//  DOM REFS
// ══════════════════════════════════════════════════════
const dropZone         = document.getElementById('drop-zone');
const fileInput        = document.getElementById('file-input');
const imageGrid        = document.getElementById('image-grid');
const qualitySlider    = document.getElementById('quality-slider');
const qualityValue     = document.getElementById('quality-value');
const formatSelect     = document.getElementById('format-select');
const compressBtn      = document.getElementById('compress-btn');
const compressBtnText  = document.getElementById('compress-btn-text');
const compressProgress = document.getElementById('compress-progress');
const targetToggle     = document.getElementById('target-toggle');
const targetInput      = document.getElementById('target-size-input');
const targetUnit       = document.getElementById('target-unit');
const themeToggle      = document.getElementById('theme-toggle');
const installBtn       = document.getElementById('install-btn');
const toast            = document.getElementById('toast');
const modalBackdrop    = document.getElementById('modal-backdrop');
const modal            = document.getElementById('modal');

// Stats bar elements
const elCount       = document.getElementById('stat-count');
const elTotalOrig   = document.getElementById('stat-total-orig');
const elTotalEst    = document.getElementById('stat-total-est');
const elSavingsPct  = document.getElementById('stat-savings-pct');
const statsBar      = document.getElementById('stats-bar');

// ══════════════════════════════════════════════════════
//  UTILITIES
// ══════════════════════════════════════════════════════
let _uid = 0;
const uid = () => ++_uid;

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload  = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function tick() {
  return new Promise(r => requestAnimationFrame(r));
}

// ══════════════════════════════════════════════════════
//  TOAST
// ══════════════════════════════════════════════════════
let _toastTimer;
function showToast(msg, duration = 3200) {
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}

// ══════════════════════════════════════════════════════
//  THEME
// ══════════════════════════════════════════════════════
function initTheme() {
  const saved = localStorage.getItem('sc-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  themeToggle.textContent = theme === 'dark' ? '☀️' : '🌙';
  localStorage.setItem('sc-theme', theme);
}

themeToggle.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

// ══════════════════════════════════════════════════════
//  PWA INSTALL
// ══════════════════════════════════════════════════════
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  state.deferredInstall = e;
  installBtn.classList.add('visible');
});

installBtn.addEventListener('click', async () => {
  if (!state.deferredInstall) return;
  state.deferredInstall.prompt();
  const { outcome } = await state.deferredInstall.userChoice;
  if (outcome === 'accepted') installBtn.classList.remove('visible');
  state.deferredInstall = null;
});

// ══════════════════════════════════════════════════════
//  STATS BAR
// ══════════════════════════════════════════════════════
function updateStats() {
  const n = state.images.length;
  if (n === 0) {
    statsBar.classList.remove('visible');
    return;
  }
  statsBar.classList.add('visible');

  const totalOrig = state.images.reduce((s, i) => s + i.originalSize, 0);

  // If we have actual results, show real numbers; else show estimate
  if (state.results.length > 0 && state.results.length === n) {
    const totalComp = state.results.reduce((s, r) => s + r.size, 0);
    const savedPct  = Math.round(((totalOrig - totalComp) / totalOrig) * 100);
    elCount.textContent     = n;
    elTotalOrig.textContent = formatBytes(totalOrig);
    elTotalEst.textContent  = formatBytes(totalComp);
    elSavingsPct.textContent = '-' + savedPct + '%';
  } else {
    // Estimate based on preset ratio
    const ratio = EST_RATIO[settings.preset] ?? 0.35;
    const estBytes = Math.round(totalOrig * ratio);
    const estPct   = Math.round((1 - ratio) * 100);
    elCount.textContent     = n;
    elTotalOrig.textContent = formatBytes(totalOrig);
    elTotalEst.textContent  = '~' + formatBytes(estBytes);
    elSavingsPct.textContent = '~' + estPct + '% est';
  }
}

// ══════════════════════════════════════════════════════
//  IMAGE MANAGEMENT
// ══════════════════════════════════════════════════════
async function addFiles(files) {
  const remaining = 20 - state.images.length;
  if (remaining <= 0) { showToast('⚠️ Max 20 photos reached'); return; }

  const validTypes = ['image/jpeg','image/png','image/webp','image/gif','image/bmp','image/avif'];
  const toAdd = Array.from(files).filter(f => validTypes.includes(f.type)).slice(0, remaining);

  if (toAdd.length === 0) { showToast('⚠️ Only JPG, PNG, WEBP supported'); return; }
  if (Array.from(files).length > remaining) {
    showToast(`ℹ️ Added ${toAdd.length} photos (limit 20)`);
  }

  for (const file of toAdd) {
    const id  = uid();
    const url = URL.createObjectURL(file);
    let w = 0, h = 0;
    try { const img = await loadImage(url); w = img.naturalWidth; h = img.naturalHeight; } catch(e){}
    state.images.push({ id, file, name: file.name, originalSize: file.size, originalUrl: url, width: w, height: h });
    renderCard(id);
  }

  updateDropZone();
  updateCompressBtn();
  updateStats();
}

function renderCard(id) {
  const item = state.images.find(i => i.id === id);
  if (!item) return;

  const card = document.createElement('div');
  card.className = 'img-card';
  card.id = `card-${id}`;
  card.dataset.id = id;
  card.style.cssText = 'opacity:0;transform:scale(0.8);transition:opacity 0.22s,transform 0.22s';

  card.innerHTML = `
    <img src="${item.originalUrl}" alt="${item.name}" loading="lazy">
    <div class="card-info">
      <div class="card-name">${item.name}</div>
      <span class="card-size-badge">${formatBytes(item.originalSize)}</span>
    </div>
    <button class="card-remove" title="Remove" onclick="removeImage(${id})">✕</button>
    <div class="card-status" id="status-${id}"></div>
  `;

  // Click to open modal if result exists
  card.addEventListener('click', e => {
    if (e.target.closest('.card-remove')) return;
    const result = state.results.find(r => r.id === id);
    if (result) openModal(id);
  });

  imageGrid.appendChild(card);
  requestAnimationFrame(() => {
    card.style.opacity  = '1';
    card.style.transform = 'scale(1)';
  });
}

function removeImage(id) {
  const item = state.images.find(i => i.id === id);
  if (item) URL.revokeObjectURL(item.originalUrl);

  const result = state.results.find(r => r.id === id);
  if (result) URL.revokeObjectURL(result.url);

  state.images  = state.images.filter(i => i.id !== id);
  state.results = state.results.filter(r => r.id !== id);

  const card = document.getElementById(`card-${id}`);
  if (card) {
    card.style.transition = 'opacity 0.18s, transform 0.18s';
    card.style.opacity    = '0';
    card.style.transform  = 'scale(0.7)';
    setTimeout(() => card.remove(), 200);
  }

  setTimeout(() => {
    updateDropZone();
    updateCompressBtn();
    updateStats();
  }, 220);
}

function updateDropZone() {
  const has = state.images.length > 0;
  dropZone.classList.toggle('has-images', has);
  document.getElementById('compact-count').textContent =
    `${state.images.length} photo${state.images.length !== 1 ? 's' : ''}`;
}

function updateCompressBtn() {
  const n = state.images.length;
  if (n === 0) {
    compressBtn.disabled = true;
    compressBtnText.textContent = 'Add photos to compress';
  } else {
    compressBtn.disabled = false;
    compressBtnText.textContent = `⚡ Compress ${n} photo${n !== 1 ? 's' : ''}`;
  }
  compressProgress.style.width = '0%';
}

// ══════════════════════════════════════════════════════
//  DROP / FILE INPUT EVENTS
// ══════════════════════════════════════════════════════
dropZone.addEventListener('click', e => {
  if (e.target.closest('.add-more-btn')) return;
  fileInput.click();
});
document.getElementById('add-more-btn').addEventListener('click', e => {
  e.stopPropagation();
  fileInput.click();
});
fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });

dropZone.addEventListener('dragover',  e => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  addFiles(e.dataTransfer.files);
});
dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });

document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

// ══════════════════════════════════════════════════════
//  QUALITY SLIDER
// ══════════════════════════════════════════════════════
qualitySlider.addEventListener('input', () => {
  const v = parseInt(qualitySlider.value);
  settings.quality = v / 100;
  qualityValue.textContent = v + '%';
  qualitySlider.style.setProperty('--pct', v + '%');
  deselectPresets();
  settings.preset = 'custom';
  updateStats();
});

formatSelect.addEventListener('change', () => {
  settings.format = formatSelect.value;
  deselectPresets();
  settings.preset = 'custom';
  updateStats();
});

// ══════════════════════════════════════════════════════
//  TARGET SIZE TOGGLE
// ══════════════════════════════════════════════════════
let targetActive = false;
targetToggle.addEventListener('click', () => {
  targetActive = !targetActive;
  targetToggle.classList.toggle('active', targetActive);
  targetToggle.setAttribute('aria-pressed', targetActive);
  targetInput.classList.toggle('visible', targetActive);
  targetUnit.classList.toggle('visible', targetActive);
  qualitySlider.disabled = targetActive;
  qualitySlider.parentElement.parentElement.style.opacity = targetActive ? '0.45' : '1';
});

// ══════════════════════════════════════════════════════
//  PRESETS
// ══════════════════════════════════════════════════════
document.querySelectorAll('.preset-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    const key = chip.dataset.preset;
    const p   = PRESETS[key];
    if (!p) return;
    Object.assign(settings, p, { preset: key });

    const pct = Math.round(p.quality * 100);
    qualitySlider.value = pct;
    qualityValue.textContent = pct + '%';
    qualitySlider.style.setProperty('--pct', pct + '%');
    formatSelect.value = p.format;

    // Deactivate target mode
    if (targetActive) {
      targetActive = false;
      targetToggle.classList.remove('active');
      targetToggle.setAttribute('aria-pressed', 'false');
      targetInput.classList.remove('visible');
      targetUnit.classList.remove('visible');
      qualitySlider.disabled = false;
      qualitySlider.parentElement.parentElement.style.opacity = '1';
    }

    deselectPresets();
    chip.classList.add('active');
    chip.setAttribute('aria-pressed', 'true');
    updateStats();
  });
});

function deselectPresets() {
  document.querySelectorAll('.preset-chip').forEach(c => {
    c.classList.remove('active');
    c.setAttribute('aria-pressed', 'false');
  });
}

// ══════════════════════════════════════════════════════
//  SAVE MODE
// ══════════════════════════════════════════════════════
document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.mode-btn').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-pressed', 'true');
    state.saveMode = btn.dataset.mode;
  });
});

// ══════════════════════════════════════════════════════
//  COMPRESSION ENGINE
// ══════════════════════════════════════════════════════

function isFormatSupported(mime) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    return c.toDataURL(mime).startsWith('data:' + mime);
  } catch { return false; }
}

/**
 * Encode image onto canvas with given dimensions, format, quality.
 * Returns { blob, width, height }
 */
function encodeCanvas(img, w, h, format, quality) {
  return new Promise(resolve => {
    const canvas = document.createElement('canvas');
    canvas.width  = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    canvas.toBlob(blob => resolve({ blob, width: w, height: h }), format, quality);
  });
}

/**
 * Binary-search compression: converges in 8 iterations to meet targetBytes.
 * Falls back to dimension reduction if quality floor is hit.
 */
async function binarySearchCompress(img, w, h, format, targetBytes) {
  let lo = 0.10, hi = 0.90;
  let best = null;

  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    const result = await encodeCanvas(img, w, h, format, mid);
    if (result.blob.size <= targetBytes) {
      best = result;
      lo   = mid; // can afford higher quality
    } else {
      hi = mid;   // need lower quality
    }
  }
  if (best) return best;

  // Still too large — shrink dimensions progressively
  for (let scale = 0.85; scale >= 0.20; scale -= 0.10) {
    const sw = Math.round(w * scale), sh = Math.round(h * scale);
    const r  = await encodeCanvas(img, sw, sh, format, 0.60);
    if (r.blob.size <= targetBytes) return r;
  }

  // Absolute fallback
  return encodeCanvas(img, w, h, format, 0.15);
}

/**
 * Compress one image item. Returns { blob, width, height }.
 */
async function compressImage(item) {
  const img = await loadImage(item.originalUrl);
  let w = img.naturalWidth, h = img.naturalHeight;

  // Apply max dimension (maintain aspect ratio)
  const maxDim = settings.maxDimension;
  if (maxDim && (w > maxDim || h > maxDim)) {
    const ratio = Math.min(maxDim / w, maxDim / h);
    w = Math.round(w * ratio);
    h = Math.round(h * ratio);
  }

  // Resolve output format
  let fmt = settings.format;
  if (!isFormatSupported(fmt)) fmt = 'image/jpeg';

  // Target bytes mode
  if (targetActive) {
    const val  = parseFloat(targetInput.value);
    const unit = targetUnit.value;
    if (!isNaN(val) && val > 0) {
      const targetBytes = unit === 'kb' ? val * 1024 : val * 1024 * 1024;
      return binarySearchCompress(img, w, h, fmt, targetBytes);
    }
  }

  // Quality mode
  return encodeCanvas(img, w, h, fmt, settings.quality);
}

// ══════════════════════════════════════════════════════
//  BATCH COMPRESSION
// ══════════════════════════════════════════════════════
async function compressAll() {
  if (state.images.length === 0 || state.isCompressing) return;

  // Clear previous results
  state.results.forEach(r => URL.revokeObjectURL(r.url));
  state.results = [];
  state.images.forEach(item => {
    const s = document.getElementById(`status-${item.id}`);
    if (s) { s.className = 'card-status'; s.innerHTML = ''; }
  });

  state.isCompressing = true;
  compressBtn.disabled = true;
  compressBtnText.textContent = '⏳ Compressing…';
  compressProgress.style.width = '0%';

  let done = 0, totalSaved = 0;

  for (const item of state.images) {
    // Show spinner
    const statusEl = document.getElementById(`status-${item.id}`);
    if (statusEl) {
      statusEl.className = 'card-status processing visible';
      statusEl.innerHTML = `<div class="status-spinner"></div>`;
    }

    // Yield so UI renders
    await tick();

    try {
      const { blob, width, height } = await compressImage(item);
      const url       = URL.createObjectURL(blob);
      const savings   = Math.max(0, item.originalSize - blob.size);
      const savedPct  = item.originalSize > 0 ? Math.round((savings / item.originalSize) * 100) : 0;

      state.results.push({ id: item.id, blob, url, size: blob.size, savings, savingsPct: savedPct, width, height });
      totalSaved += savings;

      if (statusEl) {
        statusEl.className = 'card-status done visible';
        statusEl.innerHTML = `<div class="status-emoji">✅</div><div class="status-pct">-${savedPct}%</div>`;
      }

      // Update size badge on card
      const badge = document.querySelector(`#card-${item.id} .card-size-badge`);
      if (badge) badge.textContent = `${formatBytes(item.originalSize)} → ${formatBytes(blob.size)}`;

    } catch (err) {
      console.error('Compression error:', item.name, err);
      if (statusEl) {
        statusEl.className = 'card-status error visible';
        statusEl.innerHTML = `<div class="status-emoji">❌</div>`;
      }
    }

    done++;
    compressProgress.style.width = Math.round((done / state.images.length) * 100) + '%';
    compressBtnText.textContent  = `⏳ ${done}/${state.images.length}…`;
    await tick();
  }

  state.isCompressing = false;
  updateStats(); // show actual numbers
  updateCompressBtn();

  const successCount = state.results.length;
  showToast(`✅ Done! ${successCount} photo${successCount !== 1 ? 's' : ''} · Saved ${formatBytes(totalSaved)}`);

  // Auto-trigger download
  if (successCount > 0) {
    await tick();
    await downloadAll();
  }
}

compressBtn.addEventListener('click', compressAll);

// ══════════════════════════════════════════════════════
//  DOWNLOAD — individual files, then reset
// ══════════════════════════════════════════════════════
function getExtension(mime) {
  return { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' }[mime] || 'jpg';
}

/**
 * Download a single compressed result.
 * Naming logic:
 *  - 'copy' mode: "filename_compressed.ext"
 *  - 'replace' mode: "filename.ext" (same name as original, overwrites on save)
 */
function downloadSingle(result, item, mode) {
  const ext      = getExtension(settings.format);
  const basename = item ? item.name.replace(/\.[^/.]+$/, '') : `image-${result.id}`;

  let fileName;
  if (mode === 'replace') {
    // Same filename so browser replaces if user saves to same location
    fileName = basename + '.' + ext;
  } else {
    fileName = basename + '_compressed.' + ext;
  }

  const a = document.createElement('a');
  a.href     = result.url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Download all results sequentially (individual files), then reset the app.
 */
async function downloadAll() {
  if (state.results.length === 0) return;

  const mode = state.saveMode;
  showToast(`⬇️ Downloading ${state.results.length} photo${state.results.length !== 1 ? 's' : ''}…`);

  for (let i = 0; i < state.results.length; i++) {
    const r    = state.results[i];
    const item = state.images.find(im => im.id === r.id);
    downloadSingle(r, item, mode);
    if (state.results.length > 1) await new Promise(res => setTimeout(res, 450));
  }

  // Reset app after short delay
  setTimeout(() => resetApp(), 1800);
}

/**
 * Reset the app to initial state (ready for new batch).
 */
function resetApp() {
  // Revoke all object URLs
  state.images.forEach(i => URL.revokeObjectURL(i.originalUrl));
  state.results.forEach(r => URL.revokeObjectURL(r.url));

  state.images  = [];
  state.results = [];
  state.isCompressing = false;

  // Clear grid
  imageGrid.innerHTML = '';

  updateDropZone();
  updateCompressBtn();
  updateStats();
  showToast('✨ Ready for next batch!');
}

// ══════════════════════════════════════════════════════
//  BEFORE / AFTER MODAL
// ══════════════════════════════════════════════════════
let _currentModalId = null;
let _baActive       = false;

function openModal(id) {
  const item   = state.images.find(i => i.id === id);
  const result = state.results.find(r => r.id === id);
  if (!item || !result) return;
  _currentModalId = id;

  document.getElementById('modal-title').textContent      = item.name;
  document.getElementById('stat-original').textContent    = formatBytes(item.originalSize);
  document.getElementById('stat-compressed').textContent  = formatBytes(result.size);
  document.getElementById('stat-reduction').textContent   = '-' + result.savingsPct + '%';
  document.getElementById('stat-resolution').textContent  = `${result.width}×${result.height}`;

  document.getElementById('ba-original').src = item.originalUrl;
  document.getElementById('ba-after').src    = result.url;

  // Reset slider to center
  const handle = document.getElementById('ba-handle');
  const clip   = document.getElementById('ba-after-clip');
  handle.style.left  = '50%';
  clip.style.width   = '50%';

  document.getElementById('modal-download-btn').onclick = () => {
    downloadSingle(result, item, state.saveMode);
    showToast('⬇️ Downloaded!');
  };

  modalBackdrop.classList.add('open');
  initBASlider();
}

function closeModal() {
  modalBackdrop.classList.remove('open');
  cleanupBASlider();
  _currentModalId = null;
}

document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-close-btn').addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', e => { if (e.target === modalBackdrop) closeModal(); });

// BA Slider
function initBASlider() {
  const container = document.getElementById('ba-container');
  container.addEventListener('mousedown', baStart);
  container.addEventListener('touchstart', baStart, { passive: false });
}

function cleanupBASlider() {
  const container = document.getElementById('ba-container');
  if (container) {
    container.removeEventListener('mousedown', baStart);
    container.removeEventListener('touchstart', baStart);
  }
  document.removeEventListener('mousemove', baMove);
  document.removeEventListener('mouseup',   baEnd);
  document.removeEventListener('touchmove', baMove);
  document.removeEventListener('touchend',  baEnd);
}

function baStart(e) {
  _baActive = true;
  e.preventDefault();
  document.addEventListener('mousemove', baMove, { passive: false });
  document.addEventListener('mouseup',   baEnd);
  document.addEventListener('touchmove', baMove, { passive: false });
  document.addEventListener('touchend',  baEnd);
  baMove(e);
}

function baMove(e) {
  if (!_baActive) return;
  e.preventDefault();
  const container = document.getElementById('ba-container');
  const rect      = container.getBoundingClientRect();
  const clientX   = e.touches ? e.touches[0].clientX : e.clientX;
  const pct       = Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
  document.getElementById('ba-handle').style.left           = pct + '%';
  document.getElementById('ba-after-clip').style.width      = pct + '%';
  // Make the clip image fill its parent width
  const afterImg = document.getElementById('ba-after');
  afterImg.style.width = rect.width + 'px';
}

function baEnd() {
  _baActive = false;
  document.removeEventListener('mousemove', baMove);
  document.removeEventListener('mouseup',   baEnd);
  document.removeEventListener('touchmove', baMove);
  document.removeEventListener('touchend',  baEnd);
}

// ══════════════════════════════════════════════════════
//  INIT
// ══════════════════════════════════════════════════════
function init() {
  initTheme();
  updateDropZone();
  updateCompressBtn();
  updateStats();

  // Init slider display
  const v = parseInt(qualitySlider.value);
  qualitySlider.style.setProperty('--pct', v + '%');
  qualityValue.textContent = v + '%';

  // Register SW
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Auto-select Balanced preset
  document.querySelector('[data-preset="balanced"]').click();
}

init();
