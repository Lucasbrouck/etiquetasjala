const socket = io();

// State
let categories = [];
let products = [];
let users = [];
let requireResponsible = false;
let expiringAlertCount = 0;
let expiringState = { today: '', tomorrow: '', weekEnd: '', summary: { expired: 0, today: 0, tomorrow: 0, week: 0, urgent: 0 }, labels: [] };
let activeExpiringFilter = 'expired';
let printQueue = [];
let activeCategoryId = null;
let html5QrScanner = null;
let lastScannedCode = '';
let lastScannedTime = 0;
let autoRetryTimer = null;
let deferredInstallPrompt = null;
let swRegistration = null;
let audioCtx = null;
let permissionsRequested = false;

// DOM Elements
const screens = { login: document.getElementById('loginScreen'), app: document.getElementById('appScreen') };
const tabs = {
  pdv: document.getElementById('pdvTab'),
  expiring: document.getElementById('expiringTab'),
  crud: document.getElementById('crudTab')
};
const navButtons = document.querySelectorAll('.nav-btn');
const connStatus = document.getElementById('connectionStatus');
const queuePanel = document.getElementById('queuePanel');

// ==========================================
// 0. PERSISTENT AUTH (COOKIE + LOCALSTORAGE + INDEXEDDB)
// ==========================================
const AUTH_COOKIE_NAME = 'etiquetas_auth';
const IDB_NAME = 'etiquetas_pwa_db';
const IDB_STORE = 'auth';

function setAuthCookie(authObj) {
  try {
    const encoded = encodeURIComponent(JSON.stringify(authObj));
    const secureFlag = location.protocol === 'https:' ? '; Secure' : '';
    // 10 years max-age + far future expires so cookie practically never expires
    document.cookie = `${AUTH_COOKIE_NAME}=${encoded}; Max-Age=315360000; Expires=Fri, 31 Dec 2039 23:59:59 GMT; Path=/; SameSite=Lax${secureFlag}`;
  } catch (e) {}
}

function getAuthCookie() {
  try {
    const cookies = document.cookie ? document.cookie.split('; ') : [];
    for (const part of cookies) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const key = part.slice(0, idx);
      if (key === AUTH_COOKIE_NAME) {
        return JSON.parse(decodeURIComponent(part.slice(idx + 1)));
      }
    }
  } catch (e) {}
  return null;
}

function clearAuthCookie() {
  try {
    document.cookie = `${AUTH_COOKIE_NAME}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; SameSite=Lax`;
  } catch (e) {}
}

function openAuthDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveAuthToIDB(authObj) {
  try {
    const db = await openAuthDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(authObj, 'session');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {}
}

async function getAuthFromIDB() {
  try {
    const db = await openAuthDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get('session');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  }
}

async function clearAuthFromIDB() {
  try {
    const db = await openAuthDB();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete('session');
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  } catch (e) {}
}

function saveAuth(authObj) {
  try {
    localStorage.setItem('etiquetas_auth', JSON.stringify(authObj));
    localStorage.removeItem('luflex_auth');
  } catch (e) {}
  setAuthCookie(authObj);
  saveAuthToIDB(authObj);
}

async function loadPersistedAuth() {
  let found = null;
  try {
    const raw = localStorage.getItem('etiquetas_auth') || localStorage.getItem('luflex_auth');
    if (raw) found = JSON.parse(raw);
  } catch (e) {}

  if (!found) found = getAuthCookie();
  if (!found) found = await getAuthFromIDB();

  if (found && found.storeId && found.password) {
    // Re-hydrate all 3 stores so persistence stays strong
    saveAuth(found);
    return found;
  }
  return null;
}

function clearAuth() {
  try {
    localStorage.removeItem('etiquetas_auth');
    localStorage.removeItem('luflex_auth');
  } catch (e) {}
  clearAuthCookie();
  clearAuthFromIDB();
}

// ==========================================
// 0.5. PWA, PERMISSIONS, SOUND & VIBRATION
// ==========================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => { swRegistration = reg; })
      .catch(() => {});
  });

  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'OPEN_EXPIRING_TAB') {
      if (screens.app.classList.contains('active')) {
        switchTab('expiringTab');
      }
    }
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const btnLoginInstall = document.getElementById('btnInstallPwaLogin');
  const btnNavInstall = document.getElementById('btnInstallPwaNav');
  if (btnLoginInstall) btnLoginInstall.style.display = 'block';
  if (btnNavInstall) btnNavInstall.style.display = 'flex';
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  const btnLoginInstall = document.getElementById('btnInstallPwaLogin');
  const btnNavInstall = document.getElementById('btnInstallPwaNav');
  if (btnLoginInstall) btnLoginInstall.style.display = 'none';
  if (btnNavInstall) btnNavInstall.style.display = 'none';
  showToast('Aplicativo instalado!', 'success');
});

async function triggerPwaInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  const btnLoginInstall = document.getElementById('btnInstallPwaLogin');
  const btnNavInstall = document.getElementById('btnInstallPwaNav');
  if (btnLoginInstall) btnLoginInstall.style.display = 'none';
  if (btnNavInstall) btnNavInstall.style.display = 'none';
}

const btnInstallLogin = document.getElementById('btnInstallPwaLogin');
if (btnInstallLogin) btnInstallLogin.addEventListener('click', triggerPwaInstall);
const btnInstallNav = document.getElementById('btnInstallPwaNav');
if (btnInstallNav) btnInstallNav.addEventListener('click', triggerPwaInstall);

function unlockAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  } catch (e) {}
}

function playBeep(freq, durationMs, delayMs = 0, volume = 0.22, type = 'sine') {
  try {
    unlockAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime + delayMs / 1000;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationMs / 1000);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + durationMs / 1000);
  } catch (e) {}
}

function playScanFeedback(kind) {
  if (kind === 'success') {
    playBeep(880, 80, 0, 0.25, 'sine');
    playBeep(1320, 130, 85, 0.25, 'sine');
    if (navigator.vibrate) navigator.vibrate(120);
  } else if (kind === 'warning') {
    playBeep(520, 120, 0, 0.22, 'triangle');
    if (navigator.vibrate) navigator.vibrate([70, 50, 70]);
  } else {
    playBeep(240, 130, 0, 0.25, 'sawtooth');
    playBeep(180, 170, 140, 0.25, 'sawtooth');
    if (navigator.vibrate) navigator.vibrate([180, 70, 180]);
  }
}

async function requestUpfrontPermissions() {
  if (permissionsRequested) return;
  permissionsRequested = true;

  // 1. Unlock AudioContext for scanner sound feedback
  unlockAudio();

  // 2. Request Notifications permission (for PWA expiring alerts)
  if ('Notification' in window && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch (e) {}
  }

  // 3. Pre-request Camera permission once so QR scanner opens immediately
  try {
    const alreadyPrompted = localStorage.getItem('etiquetas_cam_prompted');
    if (!alreadyPrompted && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      localStorage.setItem('etiquetas_cam_prompted', '1');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      stream.getTracks().forEach(t => t.stop());
    }
  } catch (e) {}
}

// Unlock audio and request permissions on first user interaction as well
document.addEventListener('pointerdown', () => {
  unlockAudio();
  if (screens.app.classList.contains('active') && !permissionsRequested) {
    requestUpfrontPermissions();
  }
}, { passive: true });

function maybeNotifyExpiring(count) {
  if (!count || count <= 0) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const todayKey = new Date().toISOString().slice(0, 10);
  const lastRaw = localStorage.getItem('etiquetas_last_notif');
  let last = { date: '', count: 0 };
  try { if (lastRaw) last = JSON.parse(lastRaw); } catch (e) {}

  // Notify at most once per day unless urgent count increases
  if (last.date === todayKey && count <= last.count) return;
  localStorage.setItem('etiquetas_last_notif', JSON.stringify({ date: todayKey, count }));

  const body = count === 1
    ? 'Você tem 1 etiqueta vencida ou vencendo hoje.'
    : `Você tem ${count} etiquetas vencidas ou vencendo hoje.`;

  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    vibrate: [120, 60, 120],
    tag: 'etiquetas-vencendo'
  };

  if (swRegistration && swRegistration.showNotification) {
    swRegistration.showNotification('Etiquetas vencendo!', options).catch(() => {});
  } else {
    try { new Notification('Etiquetas vencendo!', options); } catch (e) {}
  }
}

function updateConnectionStatus(isOnline, hasPrinter) {
  connStatus.classList.remove('offline', 'warning');
  if (!isOnline) {
    connStatus.textContent = 'Sem conexão';
    connStatus.classList.add('offline');
  } else if (!hasPrinter) {
    connStatus.textContent = 'Conectado sem impressora';
    connStatus.classList.add('warning');
  } else {
    connStatus.textContent = 'Conectado';
  }
}

function updateExpiringBadge(count) {
  expiringAlertCount = count || 0;
  const badge = document.getElementById('expiringBadge');
  if (!badge) return;
  if (expiringAlertCount > 0) {
    badge.textContent = expiringAlertCount > 99 ? '99+' : String(expiringAlertCount);
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

// ==========================================
// 1. LOGIN & AUTO-RECONNECT
// ==========================================

// Hide Windows download link on mobile devices
if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)) {
  const dlContainer = document.getElementById('windowsDownloadContainer');
  if (dlContainer) dlContainer.style.display = 'none';
}

const urlParams = new URLSearchParams(window.location.search);
const urlStore = urlParams.get('store');
const urlPass = urlParams.get('pass');
const urlTab = urlParams.get('tab');

(async function bootstrapAuth() {
  if (urlStore && urlPass) {
    window.history.replaceState({}, document.title, window.location.pathname);
    document.getElementById('loginStoreId').value = urlStore;
    document.getElementById('loginPassword').value = urlPass;
    clearAuth();
    doLogin(urlStore, urlPass, false);
  } else {
    const saved = await loadPersistedAuth();
    if (saved) {
      document.getElementById('loginStoreId').value = saved.storeId;
      document.getElementById('loginPassword').value = saved.password;
      doLogin(saved.storeId, saved.password, true);
    }
  }
})();

document.getElementById('btnLogin').addEventListener('click', () => {
  unlockAudio();
  const storeId = document.getElementById('loginStoreId').value.trim();
  const password = document.getElementById('loginPassword').value.trim();
  const errorEl = document.getElementById('loginError');

  if (!storeId || !password) {
    errorEl.textContent = 'Preencha todos os campos';
    return;
  }

  doLogin(storeId, password, false);
});

function scheduleAutoRetry(storeId, password) {
  if (autoRetryTimer) clearTimeout(autoRetryTimer);
  autoRetryTimer = setTimeout(() => {
    if (!screens.app.classList.contains('active')) {
      doLogin(storeId, password, true);
    }
  }, 5000);
}

function doLogin(storeId, password, isAuto = false) {
  const errorEl = document.getElementById('loginError');
  const btnLogin = document.getElementById('btnLogin');
  btnLogin.textContent = 'Conectando...';
  btnLogin.disabled = true;

  socket.emit('mobile-login', { storeId, password }, (res) => {
    btnLogin.textContent = 'Acessar';
    btnLogin.disabled = false;

    if (res.success) {
      if (autoRetryTimer) {
        clearTimeout(autoRetryTimer);
        autoRetryTimer = null;
      }
      errorEl.textContent = '';
      saveAuth({ storeId, password });
      categories = res.categories || [];
      products = res.products || [];
      users = res.users || [];
      requireResponsible = !!res.requireResponsible;
      updateExpiringBadge(res.expiringAlertCount || 0);
      updateConnectionStatus(true, res.printerOnline);
      screens.login.classList.remove('active');
      screens.app.classList.add('active');
      updateUI();
      requestUpfrontPermissions();
      maybeNotifyExpiring(res.expiringAlertCount || 0);

      if (urlTab === 'expiring') {
        switchTab('expiringTab');
      }
    } else {
      // Only clear saved credentials if password is explicitly wrong
      if (res.wrongPassword) {
        clearAuth();
        errorEl.textContent = res.error;
      } else {
        // Store is offline: keep saved auth and retry automatically!
        errorEl.textContent = isAuto
          ? 'Loja offline. Tentando reconectar automaticamente...'
          : res.error;
        if (isAuto || res.offline) {
          scheduleAutoRetry(storeId, password);
        }
      }
      screens.app.classList.remove('active');
      screens.login.classList.add('active');
    }
  });
}

document.getElementById('btnLogout').addEventListener('click', () => {
  if (autoRetryTimer) clearTimeout(autoRetryTimer);
  clearAuth();
  location.reload();
});

// ==========================================
// 2. SOCKET EVENTS
// ==========================================
socket.on('sync-data', (data) => {
  if (data.categories) categories = data.categories;
  if (data.products) products = data.products;
  if (data.users) users = data.users;
  if (data.requireResponsible !== undefined) requireResponsible = !!data.requireResponsible;
  if (data.expiringAlertCount !== undefined) {
    updateExpiringBadge(data.expiringAlertCount);
    maybeNotifyExpiring(data.expiringAlertCount);
  }
  updateConnectionStatus(true, data.printerOnline);
  updateUI();
  if (tabs.expiring.classList.contains('active')) {
    fetchExpiringLabels(true);
  }
  showToast('Dados sincronizados');
});

socket.on('store-offline', () => {
  updateConnectionStatus(false, false);
  connStatus.textContent = 'Loja Offline (Computador desconectado)';
});

socket.on('disconnect', () => {
  updateConnectionStatus(false, false);
  connStatus.textContent = 'Sem conexão com o servidor';
});

socket.on('connect', async () => {
  if (screens.app.classList.contains('active')) {
    updateConnectionStatus(true, false);
    const saved = await loadPersistedAuth();
    const storeId = (saved && saved.storeId) || document.getElementById('loginStoreId').value.trim();
    const password = (saved && saved.password) || document.getElementById('loginPassword').value.trim();
    if (storeId && password) {
      socket.emit('mobile-login', { storeId, password }, (res) => {
        if (res.success) {
          categories = res.categories || [];
          products = res.products || [];
          users = res.users || [];
          requireResponsible = !!res.requireResponsible;
          updateExpiringBadge(res.expiringAlertCount || 0);
          updateConnectionStatus(true, res.printerOnline);
          updateUI();
        }
      });
    }
  }
});

// ==========================================
// 3. NAVIGATION
// ==========================================
function switchTab(targetId) {
  navButtons.forEach(b => b.classList.toggle('active', b.dataset.target === targetId));
  Object.values(tabs).forEach(t => t.classList.remove('active'));
  const targetEl = document.getElementById(targetId);
  if (targetEl) targetEl.classList.add('active');

  if (queuePanel) {
    queuePanel.style.display = targetId === 'pdvTab' ? 'flex' : 'none';
    if (targetId !== 'pdvTab') queuePanel.classList.remove('expanded');
  }

  if (targetId === 'expiringTab') {
    fetchExpiringLabels();
  }
}

navButtons.forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.target));
});

const navBrandTitle = document.getElementById('navBrandTitle');
if (navBrandTitle) {
  navBrandTitle.addEventListener('click', () => switchTab('pdvTab'));
}

// Subtabs inside Config (Products / Users)
document.querySelectorAll('.subtab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.subtab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.subtab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    const panel = document.getElementById(btn.dataset.subtab);
    if (panel) panel.classList.add('active');

    const btnNewProd = document.getElementById('btnNewProduct');
    if (btnNewProd) {
      btnNewProd.style.display = btn.dataset.subtab === 'productsSubtab' ? 'flex' : 'none';
    }
  });
});

// ==========================================
// 4. UI RENDERING
// ==========================================
function updateUI() {
  renderCategories();
  renderProducts();
  renderCrudProducts();
  renderMobileUsers();
  populateCategorySelect();

  const reqCheckbox = document.getElementById('mobileRequireResponsible');
  if (reqCheckbox) reqCheckbox.checked = requireResponsible;

  const modal = document.getElementById('productModal');
  if (modal && modal.classList.contains('active')) {
    const editId = document.getElementById('editProductId').value;
    if (editId) {
      const p = products.find(prod => prod.id === editId);
      if (p) document.getElementById('prodCategory').value = p.categoryId;
    }
  }

  const catModal = document.getElementById('categoryModal');
  if (catModal && catModal.classList.contains('active')) {
    renderCategoryList();
  }

  if (window.lucide) {
    lucide.createIcons();
  }
}

function renderCategories() {
  const container = document.getElementById('mobileCategories');
  container.innerHTML = `
    <button class="cat-pill" id="btnCustomLabel" style="background: #D97706; color: #fff; border: none; font-weight:bold;">+ Avulsa</button>
    <button class="cat-pill ${activeCategoryId === null ? 'active' : ''}" data-id="all">Todos</button>
  `;

  categories.forEach(cat => {
    const btn = document.createElement('button');
    btn.className = `cat-pill ${activeCategoryId === cat.id ? 'active' : ''}`;
    btn.textContent = cat.name;
    btn.dataset.id = cat.id;
    container.appendChild(btn);
  });

  container.querySelectorAll('.cat-pill:not(#btnCustomLabel)').forEach(btn => {
    btn.addEventListener('click', () => {
      activeCategoryId = btn.dataset.id === 'all' ? null : btn.dataset.id;
      renderCategories();
      renderProducts();
    });
  });

  const btnCustomLabel = document.getElementById('btnCustomLabel');
  if (btnCustomLabel) {
    btnCustomLabel.addEventListener('click', () => {
      document.getElementById('customName').value = '';
      document.getElementById('customValidity').value = '1';
      document.getElementById('customLabelModal').classList.add('active');
    });
  }
}

// Modals (CRUD)
const btnCloseProductModal = document.getElementById('btnCloseProductModal');
if (btnCloseProductModal) btnCloseProductModal.addEventListener('click', () => {
  document.getElementById('productModal').classList.remove('active');
});

// Custom Label Modal
const customLabelModal = document.getElementById('customLabelModal');
const btnCloseCustomLabel = document.getElementById('btnCloseCustomLabel');
if (btnCloseCustomLabel) btnCloseCustomLabel.addEventListener('click', () => {
  customLabelModal.classList.remove('active');
});

const btnConfirmCustom = document.getElementById('btnConfirmCustom');
if (btnConfirmCustom) btnConfirmCustom.addEventListener('click', () => {
  const name = document.getElementById('customName').value.trim();
  const validityDays = parseInt(document.getElementById('customValidity').value);
  const refrigerationType = document.getElementById('customRefrigeration').value;

  if (!name) {
    showToast('Informe o nome', 'warning');
    return;
  }

  const customProduct = {
    id: 'avulsa_' + Date.now(),
    name: name,
    validityDays: validityDays || 1,
    refrigerationType: refrigerationType,
    categoryId: 'avulsa'
  };

  addToQueue(customProduct);
  customLabelModal.classList.remove('active');
});

function renderProducts() {
  const container = document.getElementById('mobileProducts');
  container.innerHTML = '';

  const filtered = activeCategoryId ? products.filter(p => p.categoryId === activeCategoryId) : products;

  if (filtered.length === 0) {
    container.innerHTML = '<p class="subtitle" style="text-align:center;margin-top:20px;">Nenhum produto</p>';
    return;
  }

  filtered.forEach(p => {
    const card = document.createElement('div');
    card.className = 'prod-card';

    let badgeClass = p.refrigerationType === 'CONGELADO' ? 'badge-frozen' : (p.refrigerationType === 'REFRIGERADO' ? 'badge-refrig' : 'badge-ambient');

    const queuedItem = printQueue.find(i => i.product.id === p.id);
    const qty = queuedItem ? queuedItem.quantity : 0;

    let actionHtml = '';
    if (qty > 0) {
      actionHtml = `
        <div class="prod-action" style="background: var(--bg); border: 1px solid var(--border); border-radius: 8px; display: flex; align-items: center; padding: 2px 6px; gap: 8px;">
          <button class="btn-icon q-minus" data-id="${p.id}" style="color: var(--primary);"><i data-lucide="minus" style="width:16px;height:16px;"></i></button>
          <span style="font-weight: 700; font-size: 0.9rem; min-width: 16px; text-align: center;">${qty}</span>
          <button class="btn-icon q-plus" data-id="${p.id}" style="color: var(--primary);"><i data-lucide="plus" style="width:16px;height:16px;"></i></button>
        </div>
      `;
    } else {
      actionHtml = `
        <div class="prod-action">
          <button class="btn btn-sm btn-secondary add-to-q" style="width: 32px; height: 32px; padding: 0; display: flex; align-items: center; justify-content: center;"><i data-lucide="plus" style="width:16px;height:16px;"></i></button>
        </div>
      `;
    }

    card.innerHTML = `
      <div class="prod-info">
        <h4>${p.name}</h4>
        <div class="prod-meta">
          <span class="badge ${badgeClass}">${p.refrigerationType || 'AMBIENTE'}</span>
          <span>Val: ${p.validityDays}d</span>
        </div>
      </div>
      ${actionHtml}
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.q-minus')) {
        updateQueue(p.id, -1);
      } else if (e.target.closest('.q-plus')) {
        updateQueue(p.id, 1);
      } else {
        addToQueue(p);
      }
    });

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

function renderCrudProducts() {
  const container = document.getElementById('mobileCrudProducts');
  container.innerHTML = '';

  products.forEach(p => {
    const card = document.createElement('div');
    card.className = 'prod-card';
    card.innerHTML = `
      <div class="prod-info"><h4>${p.name}</h4><div class="prod-meta"><span>${p.code || ''}</span></div></div>
      <div class="prod-action">
        <button class="btn-icon" data-action="edit" style="color:var(--primary); margin-right:8px;"><i data-lucide="pencil" style="width: 18px; height: 18px;"></i></button>
        <button class="btn-icon" data-action="del" style="color:var(--danger);"><i data-lucide="trash-2" style="width: 18px; height: 18px;"></i></button>
      </div>
    `;

    card.querySelector('[data-action="edit"]').addEventListener('click', (e) => { e.stopPropagation(); openModal(p); });
    card.querySelector('[data-action="del"]').addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm('Excluir este produto?')) socket.emit('remote-delete-product', p.id);
    });

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

// ==========================================
// USERS CRUD (WEB MOBILE)
// ==========================================
document.getElementById('mobileRequireResponsible').addEventListener('change', (e) => {
  requireResponsible = e.target.checked;
  socket.emit('remote-update-settings', { requireResponsible });
  showToast(requireResponsible ? 'Responsável obrigatório ativado' : 'Responsável opcional');
});

document.getElementById('btnAddMobileUser').addEventListener('click', () => {
  const input = document.getElementById('newMobileUserName');
  const name = input.value.trim();
  if (!name) {
    showToast('Informe o nome do responsável', 'warning');
    return;
  }
  socket.emit('remote-create-user', name);
  input.value = '';
  showToast('Adicionando responsável...');
});

function renderMobileUsers() {
  const container = document.getElementById('mobileUsersList');
  if (!container) return;
  container.innerHTML = '';

  if (users.length === 0) {
    container.innerHTML = '<p class="subtitle" style="text-align:center;margin-top:16px;">Nenhum responsável cadastrado</p>';
    return;
  }

  users.forEach(u => {
    const card = document.createElement('div');
    card.className = 'prod-card';
    card.style.cursor = 'default';
    card.innerHTML = `
      <div class="prod-info"><h4>${u.name}</h4></div>
      <div class="prod-action">
        <button class="btn-icon" data-action="edit" style="color:var(--primary); margin-right:8px;"><i data-lucide="pencil" style="width: 18px; height: 18px;"></i></button>
        <button class="btn-icon" data-action="del" style="color:var(--danger);"><i data-lucide="trash-2" style="width: 18px; height: 18px;"></i></button>
      </div>
    `;

    card.querySelector('[data-action="edit"]').addEventListener('click', () => {
      const newName = prompt('Editar responsável:', u.name);
      if (newName && newName.trim()) {
        socket.emit('remote-update-user', { id: u.id, name: newName.trim() });
        showToast('Atualizando...');
      }
    });

    card.querySelector('[data-action="del"]').addEventListener('click', () => {
      if (confirm(`Excluir o responsável "${u.name}"?`)) {
        socket.emit('remote-delete-user', u.id);
        showToast('Excluindo...');
      }
    });

    container.appendChild(card);
  });

  if (window.lucide) lucide.createIcons();
}

// ==========================================
// 5. QUEUE LOGIC & RESPONSIBLE MODAL ON PRINT
// ==========================================
document.getElementById('queueHeader').addEventListener('click', (e) => {
  if (e.target.closest('#btnClearQueue')) {
    if (confirm('Tem certeza que deseja limpar toda a fila?')) {
      printQueue = [];
      updateQueueUI();
      showToast('Fila limpa');
    }
    return;
  }
  if (printQueue.length > 0) queuePanel.classList.toggle('expanded');
});

function addToQueue(product) {
  const existing = printQueue.find(i => i.product.id === product.id);
  if (existing) existing.quantity++;
  else printQueue.push({ product, quantity: 1 });

  updateQueueUI();
  showToast(`${product.name} adicionado`);
}

function updateQueue(productId, delta) {
  const item = printQueue.find(i => i.product.id === productId);
  if (item) {
    item.quantity += delta;
    if (item.quantity <= 0) printQueue = printQueue.filter(i => i.product.id !== productId);
    updateQueueUI();
  }
}

function updateQueueUI() {
  const count = printQueue.reduce((acc, item) => acc + item.quantity, 0);
  document.getElementById('queueCount').textContent = `${count} etiquetas na fila`;

  const btnPrintText = document.getElementById('btnPrintText');
  if (btnPrintText) {
    btnPrintText.textContent = `IMPRIMIR ${count > 0 ? `(${count})` : 'ETIQUETAS'}`;
  }
  const btnPrint = document.getElementById('btnMobilePrint');
  if (btnPrint) btnPrint.disabled = count === 0;

  const body = document.getElementById('queueBody');
  if (body) body.innerHTML = '';

  if (document.getElementById('pdvTab').classList.contains('active')) {
    renderProducts();
  }

  if (count === 0) {
    if (queuePanel) queuePanel.classList.remove('expanded');
    return;
  }

  printQueue.forEach(item => {
    const div = document.createElement('div');
    div.className = 'queue-item';
    div.innerHTML = `
      <div><strong>${item.product.name}</strong></div>
      <div class="qty-controls">
        <button onclick="updateQueue('${item.product.id}', -1)"><i data-lucide="minus" style="width:14px;height:14px;"></i></button>
        <span>${item.quantity}</span>
        <button onclick="updateQueue('${item.product.id}', 1)"><i data-lucide="plus" style="width:14px;height:14px;"></i></button>
      </div>
    `;
    body.appendChild(div);
  });

  if (window.lucide) {
    lucide.createIcons();
  }
}

const responsibleModal = document.getElementById('responsibleModal');
document.getElementById('btnCloseResponsibleModal').addEventListener('click', () => {
  responsibleModal.classList.remove('active');
});
document.getElementById('btnMobilePrintWithoutResp').addEventListener('click', () => {
  responsibleModal.classList.remove('active');
  executeMobilePrint('');
});
document.getElementById('btnGoToUsers').addEventListener('click', () => {
  responsibleModal.classList.remove('active');
  switchTab('crudTab');
  const usersSubBtn = document.querySelector('[data-subtab="usersSubtab"]');
  if (usersSubBtn) usersSubBtn.click();
});

document.getElementById('btnMobilePrint').addEventListener('click', () => {
  if (printQueue.length === 0) return;

  if (!requireResponsible && users.length === 0) {
    executeMobilePrint('');
    return;
  }

  openMobileResponsibleModal();
});

function openMobileResponsibleModal() {
  const list = document.getElementById('mobileResponsibleList');
  const empty = document.getElementById('mobileResponsibleEmpty');
  const footer = document.getElementById('mobileResponsibleFooter');

  list.innerHTML = '';
  if (users.length === 0) {
    list.style.display = 'none';
    empty.style.display = 'block';
  } else {
    list.style.display = 'grid';
    empty.style.display = 'none';
    users.forEach(u => {
      const btn = document.createElement('button');
      btn.className = 'responsible-btn';
      btn.textContent = u.name;
      btn.addEventListener('click', () => {
        responsibleModal.classList.remove('active');
        executeMobilePrint(u.name);
      });
      list.appendChild(btn);
    });
  }

  footer.style.display = requireResponsible ? 'none' : 'block';
  responsibleModal.classList.add('active');
  if (window.lucide) lucide.createIcons();
}

function executeMobilePrint(responsibleName) {
  if (printQueue.length === 0) return;

  const labels = printQueue.map(item => ({
    name: item.product.name,
    refrigerationType: item.product.refrigerationType,
    validityDays: item.product.validityDays,
    code: item.product.code,
    quantity: item.quantity,
    responsible: responsibleName || ''
  }));

  socket.emit('mobile-print', labels);
  printQueue = [];
  updateQueueUI();
  queuePanel.classList.remove('expanded');
  showToast('Impressão enviada para a loja!', 'success');
}

// ==========================================
// 6. EXPIRING LABELS (VENCIMENTOS + SEMÁFORO)
// ==========================================
document.getElementById('btnRefreshExpiring').addEventListener('click', () => fetchExpiringLabels());

document.querySelectorAll('.semaphore-card').forEach(card => {
  card.addEventListener('click', () => {
    activeExpiringFilter = card.dataset.filter;
    document.querySelectorAll('.semaphore-card').forEach(c => c.classList.toggle('active', c.dataset.filter === activeExpiringFilter));
    renderExpiringList();
  });
});

function fetchExpiringLabels(silent = false) {
  const container = document.getElementById('expiringList');
  if (!silent && container) {
    container.innerHTML = '<p class="subtitle" style="text-align:center;margin-top:20px;">Carregando etiquetas...</p>';
  }

  socket.emit('mobile-get-expiring-labels', {}, (res) => {
    if (!res || !res.success) {
      if (container) {
        container.innerHTML = `<p class="subtitle" style="text-align:center;margin-top:20px;">${(res && res.error) || 'Não foi possível consultar as etiquetas.'}</p>`;
      }
      return;
    }

    expiringState = res.data;
    updateSemaphoreCounts();

    const s = expiringState.summary;
    if (!silent) {
      if (s.expired > 0) activeExpiringFilter = 'expired';
      else if (s.today > 0) activeExpiringFilter = 'today';
      else if (s.tomorrow > 0) activeExpiringFilter = 'tomorrow';
      else activeExpiringFilter = 'week';

      document.querySelectorAll('.semaphore-card').forEach(c => {
        c.classList.toggle('active', c.dataset.filter === activeExpiringFilter);
      });
    }

    renderExpiringList();
  });
}

function updateSemaphoreCounts() {
  const s = expiringState.summary || { expired: 0, today: 0, tomorrow: 0, week: 0, urgent: 0 };
  document.getElementById('countExpired').textContent = s.expired || 0;
  document.getElementById('countToday').textContent = s.today || 0;
  document.getElementById('countTomorrow').textContent = s.tomorrow || 0;
  document.getElementById('countWeek').textContent = s.week || 0;
  updateExpiringBadge(s.urgent || 0);
}

function formatBrDate(isoDateStr) {
  if (!isoDateStr) return '';
  const datePart = isoDateStr.slice(0, 10);
  const [y, m, d] = datePart.split('-');
  if (!y || !m || !d) return isoDateStr;
  return `${d}/${m}`;
}

function diffDaysFromToday(expiresAt, todayStr) {
  const [y1, m1, d1] = todayStr.split('-').map(Number);
  const [y2, m2, d2] = expiresAt.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / (1000 * 60 * 60 * 24));
}

function renderExpiringList() {
  const container = document.getElementById('expiringList');
  if (!container) return;
  container.innerHTML = '';

  const { today, tomorrow, weekEnd, labels } = expiringState;
  const filtered = (labels || []).filter(l => {
    if (activeExpiringFilter === 'expired') return l.expiresAt < today;
    if (activeExpiringFilter === 'today') return l.expiresAt === today;
    if (activeExpiringFilter === 'tomorrow') return l.expiresAt === tomorrow;
    if (activeExpiringFilter === 'week') return l.expiresAt >= today && l.expiresAt <= weekEnd;
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = '<p class="subtitle" style="text-align:center;margin-top:24px;">Nenhuma etiqueta nesta faixa.</p>';
    return;
  }

  const groupsMap = new Map();
  filtered.forEach(l => {
    const key = [l.productName, l.code, l.expiresAt, l.responsible || '', l.refrigerationType || ''].join('|');
    if (!groupsMap.has(key)) {
      groupsMap.set(key, { sample: l, ids: [] });
    }
    groupsMap.get(key).ids.push(l.id);
  });

  groupsMap.forEach(group => {
    const l = group.sample;
    const qty = group.ids.length;
    const diff = diffDaysFromToday(l.expiresAt, today);

    let urgClass = 'urg-week';
    let urgText = `Em ${diff}d`;
    if (diff < 0) {
      urgClass = 'urg-expired';
      urgText = `Venceu há ${Math.abs(diff)}d`;
    } else if (diff === 0) {
      urgClass = 'urg-today';
      urgText = 'Vence HOJE';
    } else if (diff === 1) {
      urgClass = 'urg-tomorrow';
      urgText = 'Vence amanhã';
    }

    const refrigClass = l.refrigerationType === 'CONGELADO'
      ? 'badge-frozen'
      : (l.refrigerationType === 'REFRIGERADO' ? 'badge-refrig' : 'badge-ambient');

    const card = document.createElement('div');
    card.className = `expiring-card ${urgClass}`;

    card.innerHTML = `
      <div class="expiring-card-top">
        <div class="expiring-card-title">${l.productName}</div>
        ${qty > 1 ? `<span class="expiring-qty-pill">x${qty}</span>` : ''}
      </div>
      <div class="expiring-meta">
        <span class="urg-badge ${urgClass}">${urgText}</span>
        <span class="badge ${refrigClass}">${l.refrigerationType || 'AMBIENTE'}</span>
        <span>${l.code || ''}</span>
        ${l.responsible ? `<span>• Resp: <strong>${l.responsible}</strong></span>` : ''}
      </div>
      <div class="expiring-meta">
        <span>Manip: ${formatBrDate(l.manufacturedAt)} → Val: <strong>${formatBrDate(l.expiresAt)}</strong></span>
      </div>
      <div class="expiring-actions">
        <button class="btn btn-success btn-resolve-one">✓ Dar baixa${qty > 1 ? ' (1)' : ''}</button>
        ${qty > 1 ? `<button class="btn btn-secondary btn-resolve-all">Baixar todas (${qty})</button>` : ''}
      </div>
    `;

    card.querySelector('.btn-resolve-one').addEventListener('click', () => {
      resolveLabelIds([group.ids[0]]);
    });

    const btnAll = card.querySelector('.btn-resolve-all');
    if (btnAll) {
      btnAll.addEventListener('click', () => {
        if (confirm(`Dar baixa em todas as ${qty} etiquetas de "${l.productName}"?`)) {
          resolveLabelIds(group.ids);
        }
      });
    }

    container.appendChild(card);
  });
}

function resolveLabelIds(ids, onDone) {
  socket.emit('mobile-resolve-label', { ids }, (res) => {
    if (!res) {
      showToast('Erro ao dar baixa na etiqueta', 'error');
      if (onDone) onDone(null);
      return;
    }
    if (res.data) {
      expiringState = res.data;
      updateSemaphoreCounts();
      renderExpiringList();
    }
    if (!onDone) {
      if (res.resolved && res.resolved.length > 0) {
        showToast(res.resolved.length === 1 ? 'Baixa confirmada!' : `${res.resolved.length} etiquetas baixadas!`, 'success');
      } else if (res.alreadyResolved && res.alreadyResolved.length > 0) {
        showToast('Etiqueta já havia recebido baixa', 'warning');
      } else {
        showToast(res.error || 'Etiqueta não encontrada', 'error');
      }
    } else {
      onDone(res);
    }
  });
}

// ==========================================
// 7. QR CODE SCANNER MODAL (SOUND + VIBRATION + TOAST)
// ==========================================
const qrScannerModal = document.getElementById('qrScannerModal');

document.getElementById('btnOpenQrScanner').addEventListener('click', () => {
  unlockAudio();
  openQrScanner();
});

document.getElementById('btnCloseQrModal').addEventListener('click', () => {
  closeQrScanner();
});

document.getElementById('btnManualResolve').addEventListener('click', () => {
  unlockAudio();
  const input = document.getElementById('manualQrCodeInput');
  const raw = input.value.trim();
  if (!raw) return;
  handleScannedCode(raw);
  input.value = '';
});

function showQrFeedback(message, type) {
  const el = document.getElementById('qrScanFeedback');
  if (!el) return;
  el.textContent = message;
  el.className = `qr-feedback ${type}`;
  el.style.display = 'block';
}

function openQrScanner() {
  const feedback = document.getElementById('qrScanFeedback');
  if (feedback) feedback.style.display = 'none';
  qrScannerModal.classList.add('active');

  if (typeof Html5Qrcode === 'undefined') {
    showQrFeedback('Leitor de câmera indisponível. Digite o código abaixo.', 'warning');
    return;
  }

  try {
    html5QrScanner = new Html5Qrcode('qrReader');
    html5QrScanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 220, height: 220 } },
      (decodedText) => {
        handleScannedCode(decodedText);
      },
      () => {}
    ).catch(() => {
      showQrFeedback('Câmera bloqueada ou indisponível (HTTPS necessário). Use o código manual abaixo.', 'warning');
    });
  } catch (e) {
    showQrFeedback('Não foi possível iniciar a câmera. Use o código manual abaixo.', 'warning');
  }
}

function closeQrScanner() {
  qrScannerModal.classList.remove('active');
  if (html5QrScanner) {
    html5QrScanner.stop().then(() => {
      html5QrScanner.clear();
      html5QrScanner = null;
    }).catch(() => {
      html5QrScanner = null;
    });
  }
}

function handleScannedCode(rawText) {
  const cleaned = String(rawText || '').trim().toUpperCase().replace(/^ETQ:/, '');
  if (!cleaned) return;

  const now = Date.now();
  if (cleaned === lastScannedCode && now - lastScannedTime < 2000) return;
  lastScannedCode = cleaned;
  lastScannedTime = now;

  resolveLabelIds([cleaned], (res) => {
    if (!res) {
      playScanFeedback('error');
      const msg = 'Erro de conexão com a loja.';
      showQrFeedback(msg, 'error');
      showToast(msg, 'error');
      return;
    }
    if (res.resolved && res.resolved.length > 0) {
      const lbl = res.resolved[0];
      const msg = `✓ Baixa confirmada: ${lbl.productName} (${lbl.code})`;
      playScanFeedback('success');
      showQrFeedback(msg, 'success');
      showToast(msg, 'success');
    } else if (res.alreadyResolved && res.alreadyResolved.length > 0) {
      const lbl = res.alreadyResolved[0];
      const msg = `Já baixada anteriormente: ${lbl.productName} (${lbl.code})`;
      playScanFeedback('warning');
      showQrFeedback(msg, 'warning');
      showToast(msg, 'warning');
    } else {
      const msg = `Etiqueta "${cleaned}" não encontrada.`;
      playScanFeedback('error');
      showQrFeedback(msg, 'error');
      showToast(msg, 'error');
    }
  });
}

// ==========================================
// 8. CRUD MODAL (PRODUCTS)
// ==========================================
const modal = document.getElementById('productModal');
document.getElementById('btnNewProduct').addEventListener('click', () => openModal());
document.getElementById('btnCloseModal').addEventListener('click', () => modal.classList.remove('active'));

function populateCategorySelect() {
  const select = document.getElementById('prodCategory');
  select.innerHTML = '<option value="">Selecione...</option>';
  categories.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.name;
    select.appendChild(opt);
  });
}

function openModal(product = null) {
  populateCategorySelect();
  if (product) {
    document.getElementById('modalTitle').textContent = 'Editar Produto';
    document.getElementById('editProductId').value = product.id;
    document.getElementById('prodName').value = product.name;
    document.getElementById('prodCode').value = product.code || '';
    document.getElementById('prodCategory').value = product.categoryId;
    document.getElementById('prodRefrigeration').value = product.refrigerationType;
    document.getElementById('prodValidity').value = product.validityDays;
  } else {
    document.getElementById('modalTitle').textContent = 'Novo Produto';
    document.getElementById('editProductId').value = '';
    document.getElementById('prodName').value = '';
    document.getElementById('prodCode').value = '';
    document.getElementById('prodCategory').value = '';
    document.getElementById('prodRefrigeration').value = 'AMBIENTE';
    document.getElementById('prodValidity').value = '';
  }
  modal.classList.add('active');
}

document.getElementById('btnSaveProduct').addEventListener('click', () => {
  const id = document.getElementById('editProductId').value;
  const name = document.getElementById('prodName').value.trim();
  const categoryId = document.getElementById('prodCategory').value;
  const refrigerationType = document.getElementById('prodRefrigeration').value;
  const validityDays = parseInt(document.getElementById('prodValidity').value);
  let code = document.getElementById('prodCode').value.trim().toUpperCase();

  if (!name || !categoryId || !validityDays) {
    showToast('Preencha todos os campos!', 'warning');
    return;
  }

  if (!code) {
    code = name.split(' ').map(w => w[0]).join('').substring(0, 3).toUpperCase();
  }

  const productData = { name, categoryId, refrigerationType, validityDays, code };

  if (id) {
    socket.emit('remote-update-product', { id, data: productData });
  } else {
    socket.emit('remote-create-product', productData);
  }

  modal.classList.remove('active');
  showToast('Enviado para sincronização...');
});

// ==========================================
// 9. CATEGORY MODAL
// ==========================================
const catModal = document.getElementById('categoryModal');
document.getElementById('btnManageCategories').addEventListener('click', (e) => {
  e.preventDefault();
  renderCategoryList();
  catModal.classList.add('active');
});
document.getElementById('btnCloseCatModal').addEventListener('click', () => catModal.classList.remove('active'));

document.getElementById('btnAddCategory').addEventListener('click', () => {
  const name = document.getElementById('newCatName').value.trim();
  if (name) {
    socket.emit('remote-create-category', name);
    document.getElementById('newCatName').value = '';
    showToast('Adicionando...');
  }
});

function renderCategoryList() {
  const container = document.getElementById('catList');
  container.innerHTML = '';
  categories.forEach(c => {
    const card = document.createElement('div');
    card.className = 'queue-item';
    card.innerHTML = `
      <div><strong>${c.name}</strong></div>
      <div>
        <button class="btn-icon" data-action="edit" style="color:var(--primary); margin-right:8px;"><i data-lucide="pencil" style="width: 18px; height: 18px;"></i></button>
        <button class="btn-icon" data-action="del" style="color:var(--danger);"><i data-lucide="trash-2" style="width: 18px; height: 18px;"></i></button>
      </div>
    `;
    card.querySelector('[data-action="edit"]').addEventListener('click', () => {
      const newName = prompt('Editar categoria:', c.name);
      if (newName && newName.trim()) {
        socket.emit('remote-update-category', { id: c.id, name: newName.trim() });
        showToast('Atualizando...');
      }
    });
    card.querySelector('[data-action="del"]').addEventListener('click', () => {
      if (confirm(`Excluir a categoria "${c.name}"?`)) {
        socket.emit('remote-delete-category', c.id);
        showToast('Excluindo...');
      }
    });
    container.appendChild(card);
  });
}

// ==========================================
// TOAST
// ==========================================
function showToast(msg, type = '') {
  const container = document.getElementById('toastContainer');

  while (container.children.length >= 2) {
    container.removeChild(container.firstChild);
  }

  const div = document.createElement('div');
  div.className = `toast ${type}`.trim();
  div.textContent = msg;
  container.appendChild(div);

  setTimeout(() => {
    if (div.parentNode === container) {
      div.remove();
    }
  }, 2200);
}
