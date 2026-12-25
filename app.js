const STORAGE_KEY = "flockwise-data-v1";
const AUTH_STORAGE_KEY = "flockwise-auth-v1";
const LEGACY_GEMINI_KEY_STORAGE = "flockwise-gemini-api-key-v1";
const LEGACY_GEMINI_CONFIG_STORAGE = "flockwise-gemini-oauth-config-v1";
const USERNAME_AUTH_DOMAIN = "users.flockwise.invalid";
const SUPABASE_URL = String(window.FLOCKWISE_CONFIG?.supabaseUrl || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = String(window.FLOCKWISE_CONFIG?.supabaseAnonKey || "");
const CLOUD_CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

let authSession = null;
let cloudSyncReady = false;
let cloudSyncDirty = false;
let cloudSyncFailed = false;
let cloudSyncQueue = Promise.resolve();
let cloudSyncRevision = 0;
let remoteUpdatedAt = null;
let cloudPollTimer = null;

const todayISO = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

function loadData() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.batches) && Array.isArray(saved.entries)) {
      return { ...saved, liftings: Array.isArray(saved.liftings) ? saved.liftings : [] };
    }
  } catch (error) {
    console.warn("Could not read saved flock records.", error);
  }
  const data = { batches: [], entries: [], liftings: [] };
  saveData(data);
  return data;
}

function writeLocalData(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch (error) {
    console.error("Could not save flock records.", error);
    showToast("Could not save data. Check available device storage.");
    return false;
  }
}

function saveData(data) {
  if (!writeLocalData(data)) return false;
  if (cloudSyncReady) scheduleCloudSync();
  return true;
}

function setSyncStatus(title, detail) {
  $("#sync-title").textContent = title;
  $("#sync-detail").textContent = detail;
}

function createUsernameEmail(username) {
  return `${username.toLowerCase()}@${USERNAME_AUTH_DOMAIN}`;
}

async function supabaseRequest(path, { method = "GET", body, accessToken, prefer } = {}) {
  const headers = { apikey: SUPABASE_ANON_KEY };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) {
    let message = text || `Cloud request failed (${response.status}).`;
    try {
      const payload = JSON.parse(text);
      message = payload.msg || payload.message || payload.error_description || payload.error || message;
    } catch (error) {
      console.warn("Could not parse a cloud error response.", error);
    }
    const requestError = new Error(message);
    requestError.status = response.status;
    throw requestError;
  }
  return text ? JSON.parse(text) : null;
}

function storeAuthSession(session) {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch (error) {
    console.error("Could not store the sign-in session.", error);
    throw new Error("Could not save your sign-in on this device.");
  }
}

function clearAuthSession() {
  authSession = null;
  cloudSyncReady = false;
  cloudSyncDirty = false;
  cloudSyncFailed = false;
  remoteUpdatedAt = null;
  if (cloudPollTimer) {
    window.clearInterval(cloudPollTimer);
    cloudPollTimer = null;
  }
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch (error) {
    console.error("Could not clear the sign-in session.", error);
  }
}

function createSession(payload, username) {
  if (!payload.access_token || !payload.refresh_token || !payload.user?.id) {
    throw new Error("The cloud service returned an incomplete sign-in session.");
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    userId: payload.user.id,
    username,
    expiresAt: Date.now() + Number(payload.expires_in || 3600) * 1000
  };
}

async function refreshAuthSession() {
  const payload = await supabaseRequest("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: { refresh_token: authSession.refreshToken }
  });
  authSession = createSession(payload, authSession.username);
  storeAuthSession(authSession);
}

async function getAccessToken() {
  if (!authSession) throw new Error("Sign in to sync your farm data.");
  if (authSession.expiresAt <= Date.now() + 60000) await refreshAuthSession();
  return authSession.accessToken;
}

async function authenticatedSupabaseRequest(path, options = {}) {
  const accessToken = await getAccessToken();
  try {
    return await supabaseRequest(path, { ...options, accessToken });
  } catch (error) {
    if (error.status !== 401) throw error;
    await refreshAuthSession();
    return supabaseRequest(path, { ...options, accessToken: authSession.accessToken });
  }
}

function normalizeFarmData(value) {
  if (!value || !Array.isArray(value.batches) || !Array.isArray(value.entries)) {
    throw new Error("The cloud farm record has an invalid data format.");
  }
  return {
    ...value,
    batches: value.batches,
    entries: value.entries,
    liftings: Array.isArray(value.liftings) ? value.liftings : []
  };
}

function hasFarmRecords(value) {
  return value.batches.length > 0 || value.entries.length > 0 || value.liftings.length > 0;
}

async function getCloudFarmRecord() {
  const userId = encodeURIComponent(authSession.userId);
  const records = await authenticatedSupabaseRequest(
    `/rest/v1/farm_data?select=data,updated_at&user_id=eq.${userId}`
  );
  return records[0] || null;
}

async function putCloudFarmRecord(snapshot) {
  const updatedAt = new Date().toISOString();
  const records = await authenticatedSupabaseRequest("/rest/v1/farm_data?on_conflict=user_id", {
    method: "POST",
    body: { user_id: authSession.userId, data: snapshot, updated_at: updatedAt },
    prefer: "resolution=merge-duplicates,return=representation"
  });
  remoteUpdatedAt = records?.[0]?.updated_at || updatedAt;
}

function scheduleCloudSync() {
  if (!cloudSyncReady || !authSession) return;
  const revision = ++cloudSyncRevision;
  const snapshot = JSON.parse(JSON.stringify(data));
  cloudSyncDirty = true;
  cloudSyncFailed = false;
  setSyncStatus("Syncing farm data…", "Saving your latest changes to the cloud");
  cloudSyncQueue = cloudSyncQueue.then(async () => {
    await putCloudFarmRecord(snapshot);
    if (revision === cloudSyncRevision) {
      cloudSyncDirty = false;
      cloudSyncFailed = false;
      setSyncStatus("Cloud sync active", `Signed in as ${authSession.username}`);
    }
  }).catch(error => {
    console.error("Could not sync farm data.", error);
    if (revision === cloudSyncRevision) {
      cloudSyncDirty = true;
      cloudSyncFailed = true;
      setSyncStatus("Sync pending", "Saved on this device; will retry when connected");
      showToast("Cloud sync failed. Your changes remain saved on this device.");
    }
  });
}

async function refreshCloudFarmData() {
  if (!cloudSyncReady || !authSession || cloudSyncDirty || !navigator.onLine) return;
  const focusedField = document.activeElement?.closest("#app-shell input, #app-shell select, #app-shell textarea");
  if (focusedField) return;
  const record = await getCloudFarmRecord();
  if (!record || record.updated_at === remoteUpdatedAt) return;
  data = normalizeFarmData(record.data);
  if (!writeLocalData(data)) return;
  remoteUpdatedAt = record.updated_at;
  renderAll();
  setSyncStatus("Cloud sync active", `Updated ${new Date(record.updated_at).toLocaleTimeString()}`);
}

function startCloudPolling() {
  if (cloudPollTimer) window.clearInterval(cloudPollTimer);
  cloudPollTimer = window.setInterval(() => {
    if (cloudSyncDirty && cloudSyncFailed && navigator.onLine) {
      scheduleCloudSync();
      return;
    }
    refreshCloudFarmData().catch(error => {
      console.error("Could not refresh farm data from the cloud.", error);
      setSyncStatus("Cloud connection unavailable", "Local data is safe; waiting to reconnect");
    });
  }, 15000);
}

async function loadCloudFarmData() {
  const record = await getCloudFarmRecord();
  if (record) {
    data = normalizeFarmData(record.data);
    if (!writeLocalData(data)) throw new Error("Could not save the downloaded farm data on this device.");
    remoteUpdatedAt = record.updated_at;
  } else {
    data = normalizeFarmData(data);
    if (hasFarmRecords(data)) {
      const uploadLocalData = window.confirm(
        "This account has no cloud data yet. Upload the records already on this device? Choose Cancel to keep a local backup and start this account empty."
      );
      if (!uploadLocalData) {
        try {
          localStorage.setItem(`${STORAGE_KEY}-backup-${authSession.userId}`, JSON.stringify(data));
        } catch (error) {
          console.error("Could not preserve the local farm data before starting an empty cloud account.", error);
          throw new Error("Could not back up this device's records. Sign-in was cancelled to protect them.");
        }
        data = { batches: [], entries: [], liftings: [] };
        if (!writeLocalData(data)) throw new Error("Could not initialize an empty farm record on this device.");
      }
    }
    await putCloudFarmRecord(data);
  }
  cloudSyncReady = true;
  cloudSyncDirty = false;
  cloudSyncFailed = false;
}

function showSignedInApp() {
  $("#auth-screen").hidden = true;
  $("#app-shell").hidden = false;
  $("#account-name").textContent = authSession.username;
  $("#account-mode").textContent = "Cloud account";
  $("#logout-button").hidden = false;
  setSyncStatus("Cloud sync active", `Signed in as ${authSession.username}`);
  renderAll();
  startCloudPolling();
}

function loadStoredAuthSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY));
    return saved && saved.accessToken && saved.refreshToken && saved.userId && saved.username ? saved : null;
  } catch (error) {
    console.warn("Could not read the saved sign-in session.", error);
    return null;
  }
}

async function initializeCloudAuth() {
  if (!CLOUD_CONFIGURED) {
    $("#auth-screen").hidden = true;
    $("#app-shell").hidden = false;
    $("#logout-button").hidden = true;
    setSyncStatus("Local-only data", "Configure Supabase to sync across devices");
    renderAll();
    return;
  }

  $("#app-shell").hidden = true;
  $("#auth-screen").hidden = false;
  authSession = loadStoredAuthSession();
  if (!authSession) return;
  try {
    await getAccessToken();
    await loadCloudFarmData();
    showSignedInApp();
  } catch (error) {
    console.error("Could not restore cloud sign-in.", error);
    if (!navigator.onLine) {
      cloudSyncReady = true;
      cloudSyncDirty = false;
      cloudSyncFailed = false;
      showSignedInApp();
      setSyncStatus("Offline", "Using this device's saved data until reconnected");
      return;
    }
    clearAuthSession();
    $("#login-feedback").textContent = `Could not restore your sign-in: ${error.message}`;
  }
}

async function signIn(event) {
  event.preventDefault();
  const username = $("#login-username").value.trim().toLowerCase();
  const password = $("#login-password").value;
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) {
    $("#login-feedback").textContent = "User ID must be 3–32 characters and use letters, numbers, dots, underscores, or hyphens.";
    return;
  }
  $("#login-feedback").textContent = "Signing in…";
  $("#login-submit").disabled = true;
  try {
    const payload = await supabaseRequest("/auth/v1/token?grant_type=password", {
      method: "POST",
      body: { email: createUsernameEmail(username), password }
    });
    authSession = createSession(payload, username);
    storeAuthSession(authSession);
    await loadCloudFarmData();
    $("#login-password").value = "";
    $("#login-feedback").textContent = "";
    showSignedInApp();
  } catch (error) {
    console.error("Could not sign in.", error);
    clearAuthSession();
    $("#login-feedback").textContent = error.message.toLowerCase().includes("invalid login credentials")
      ? "The user ID or password is incorrect."
      : `Sign-in failed: ${error.message}`;
  } finally {
    $("#login-submit").disabled = false;
  }
}

async function signOut() {
  if (cloudSyncDirty) {
    await cloudSyncQueue;
    if (cloudSyncDirty) {
      showToast("Changes are still waiting to sync. Reconnect before signing out.");
      return;
    }
  }
  try {
    if (authSession) {
      await supabaseRequest("/auth/v1/logout", {
        method: "POST",
        accessToken: authSession.accessToken
      });
    }
  } catch (error) {
    console.error("Could not revoke the cloud session.", error);
    showToast("Signed out on this device; the cloud session could not be revoked.");
  }
  clearAuthSession();
  $("#app-shell").hidden = true;
  $("#auth-screen").hidden = false;
  $("#login-password").value = "";
  $("#login-feedback").textContent = "You are signed out.";
}

let data = loadData();
let activeView = "dashboard";
let deferredInstallPrompt = null;
let editingEntryId = null;
let bagWeightBatchId = null;

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.setTimeout(() => toast.classList.remove("show"), 2800);
}

function batchEntries(batchId) {
  return data.entries.filter(entry => entry.batchId === batchId).sort((a, b) => a.date.localeCompare(b.date));
}

function batchLiftings(batchId) {
  return data.liftings.filter(lifting => lifting.batchId === batchId);
}

function getBatchStats(batch) {
  const entries = batchEntries(batch.id);
  const mortality = entries.reduce((sum, entry) => sum + Number(entry.mortality || 0), 0);
  const liftings = batchLiftings(batch.id);
  const liftedBirds = liftings.reduce((sum, lifting) => sum + Number(lifting.birds || 0), 0);
  const startingBirds = Number(batch.birds);
  const liveBirds = Math.max(0, startingBirds - mortality - liftedBirds);
  const totalFeed = entries.reduce((sum, entry) => sum + Number(entry.feed || 0), 0);
  const latest = entries[entries.length - 1];
  const currentWeight = latest ? Number(latest.weight) : Number(batch.startWeight || 0);
  const liveBiomassKg = currentWeight * liveBirds / 1000;
  const liftedWeightKg = liftings.reduce((sum, lifting) => sum + Number(lifting.weightKg || 0), 0);
  const totalBiomassKg = liveBiomassKg + liftedWeightKg;
  const bagCounts = Number(batch.bagWeightKg) > 0 ? entries.map(entry => entryBagCount(entry, batch)) : [];
  const totalBags = bagCounts.length ? bagCounts.reduce((sum, bags) => sum + bags, 0) : null;
  return {
    entries, mortality, liftings, liftedBirds,
    mortalityPercent: startingBirds > 0 ? mortality / startingBirds * 100 : null,
    liveBirds, totalFeed, latest, currentWeight,
    liveBiomassKg, liftedWeightKg, totalBiomassKg, totalBags,
    feedEfficiency: totalBiomassKg > 0 ? totalFeed / totalBiomassKg : null
  };
}

function entryBagCount(entry, batch) {
  if (entry.bags !== undefined && entry.bags !== null && Number.isFinite(Number(entry.bags))) return Number(entry.bags);
  return Number(batch?.bagWeightKg) > 0 ? Number(entry.feed || 0) / Number(batch.bagWeightKg) : null;
}

function activeBatch() {
  return data.batches.find(batch => batch.id === $("#active-batch").value) || data.batches[0];
}

function formatMortalityPercent(stats) {
  return stats?.mortalityPercent === null || stats?.mortalityPercent === undefined
    ? "Starting bird count unavailable"
    : `${stats.mortalityPercent.toFixed(2)}% of starting birds`;
}

function prettyDate(date) {
  if (!date) return "—";
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function setSelectOptions(select, selectedId) {
  if (!select) return;
  const selected = selectedId || select.value;
  select.innerHTML = data.batches.length
    ? data.batches.map(batch => `<option value="${escapeHTML(batch.id)}">${escapeHTML(batch.name)}</option>`).join("")
    : '<option value="">Create a batch first</option>';
  if (data.batches.some(batch => batch.id === selected)) select.value = selected;
}

function syncBatchSelects(preferredId) {
  const previous = preferredId || $("#active-batch").value || data.batches[0]?.id;
  ["#active-batch", "#manage-batch", "#entry-batch", "#report-batch", "#lifting-batch"].forEach(selector => setSelectOptions($(selector), previous));
  if (!data.batches.length) {
    $("#active-batch").disabled = true;
    $("#manage-batch").disabled = true;
    $("#entry-batch").disabled = true;
    $("#report-batch").disabled = true;
    $("#lifting-batch").disabled = true;
    $("#delete-batch-button").disabled = true;
  } else {
    $("#active-batch").disabled = false;
    $("#manage-batch").disabled = false;
    $("#entry-batch").disabled = false;
    $("#report-batch").disabled = false;
    $("#lifting-batch").disabled = false;
    $("#delete-batch-button").disabled = false;
  }
}

function renderDashboard() {
  const batch = activeBatch();
  const stats = batch ? getBatchStats(batch) : null;
  const todayEntries = stats?.entries.filter(entry => entry.date === todayISO()) || [];
  const todayWater = todayEntries.reduce((sum, entry) => sum + Number(entry.water || 0), 0);
  const todayMortality = todayEntries.reduce((sum, entry) => sum + Number(entry.mortality || 0), 0);
  const todayMedicine = todayEntries.map(entry => entry.medicine).filter(Boolean).join(", ");
  $("#stat-birds").textContent = stats ? stats.liveBirds.toLocaleString() : "—";
  $("#stat-weight").textContent = stats?.latest ? Number(stats.currentWeight).toLocaleString() : "—";
  $("#stat-total-feed").textContent = stats ? stats.totalFeed.toLocaleString() : "—";
  $("#stat-total-feed-bags").textContent = !stats
    ? "No batch selected"
    : stats.totalBags !== null
      ? `${stats.totalBags.toLocaleString(undefined, { maximumFractionDigits: 2 })} bags consumed`
      : "Set bag weight to calculate bags";
  $("#stat-total-mortality").textContent = stats ? stats.mortality.toLocaleString() : "—";
  $("#stat-mortality-rate").textContent = stats ? formatMortalityPercent(stats) : "All recorded losses";
  $("#stat-batch-weight").textContent = stats ? stats.totalBiomassKg.toLocaleString(undefined, { maximumFractionDigits: 1 }) : "—";
  $("#stat-batch-weight-detail").textContent = stats
    ? `Live body weight: ${stats.liveBiomassKg.toLocaleString(undefined, { maximumFractionDigits: 1 })} kg (live birds × average weight) + ${stats.liftedWeightKg.toLocaleString(undefined, { maximumFractionDigits: 1 })} kg lifted`
    : "Live birds × average weight + lifted weight";
  $("#stat-feed-efficiency").textContent = stats && stats.feedEfficiency !== null ? stats.feedEfficiency.toFixed(2) : "—";
  $("#weight-change").textContent = stats?.latest ? `Last recorded ${prettyDate(stats.latest.date)}` : "Current batch average";

  $("#today-summary").textContent = todayEntries.length ? "Your daily record is up to date" : "Daily records for your flock";
  $("#today-water").textContent = todayEntries.length ? `${todayWater.toLocaleString()} L` : "Not recorded";
  $("#today-mortality").textContent = todayEntries.length ? `${todayMortality} birds` : "Not recorded";
  $("#today-medicine").textContent = todayEntries.length ? (todayMedicine || "None recorded") : "Not recorded";

  const recent = data.entries.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  $("#recent-entries").innerHTML = recent.map(entry => {
    const entryBatch = data.batches.find(item => item.id === entry.batchId);
    const bags = entryBagCount(entry, entryBatch);
    const feedText = bags === null
      ? `${Number(entry.feed).toLocaleString()} kg`
      : `${bags.toLocaleString(undefined, { maximumFractionDigits: 2 })} bags (${Number(entry.feed).toLocaleString()} kg)`;
    return `<tr><td>${prettyDate(entry.date)}</td><td>${escapeHTML(entryBatch?.name || "Batch removed")}</td><td>${feedText}</td><td>${Number(entry.water).toLocaleString()} L</td><td>${entry.mortality}</td><td>${Number(entry.weight).toLocaleString()} g</td></tr>`;
  }).join("");
  $("#entries-empty").classList.toggle("show", recent.length === 0);
  drawChart(stats?.entries || [], batch?.startWeight || 0);
  updateFeedConversionHint();
  updateFeedEfficiencyPreview();
}

function drawChart(entries, startWeight) {
  const canvas = $("#weight-chart");
  const empty = $("#chart-empty");
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, rect.width * dpr);
  canvas.height = Math.max(1, rect.height * dpr);
  const context = canvas.getContext("2d");
  context.scale(dpr, dpr);
  const width = rect.width;
  const height = rect.height;
  const points = entries.filter(entry => Number(entry.weight) > 0).slice(-10);
  if (!points.length) {
    empty.style.display = "grid";
    return;
  }
  empty.style.display = "none";
  const values = [Number(startWeight), ...points.map(entry => Number(entry.weight))].filter(value => value > 0);
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) { min *= .85; max *= 1.15; }
  const pad = { left: 34, right: 12, top: 16, bottom: 23 };
  const plotWidth = Math.max(1, width - pad.left - pad.right);
  const plotHeight = Math.max(1, height - pad.top - pad.bottom);
  const y = value => pad.top + (max - value) / (max - min) * plotHeight;
  const chartPoints = points.map((entry, index) => ({
    x: points.length === 1 ? pad.left + plotWidth / 2 : pad.left + index / (points.length - 1) * plotWidth,
    y: y(Number(entry.weight)),
    label: `${Number(entry.weight).toLocaleString()} g`
  }));
  context.font = "9px DM Sans, sans-serif";
  context.fillStyle = "#98a095";
  context.textAlign = "right";
  for (let tick = 0; tick <= 3; tick++) {
    const value = min + (max - min) * tick / 3;
    const ty = y(value);
    context.strokeStyle = "#edf0eb";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(pad.left, ty);
    context.lineTo(width - pad.right, ty);
    context.stroke();
    context.fillText(`${Math.round(value)}g`, pad.left - 7, ty + 3);
  }
  if (chartPoints.length > 1) {
    context.beginPath();
    chartPoints.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y));
    context.lineTo(chartPoints[chartPoints.length - 1].x, height - pad.bottom);
    context.lineTo(chartPoints[0].x, height - pad.bottom);
    context.closePath();
    context.fillStyle = "rgba(120,168,122,.10)";
    context.fill();
    context.beginPath();
    chartPoints.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y));
    context.strokeStyle = "#78a87a";
    context.lineWidth = 2;
    context.stroke();
  }
  chartPoints.forEach(point => {
    context.beginPath();
    context.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
    context.fillStyle = "#fff";
    context.fill();
    context.strokeStyle = "#609762";
    context.lineWidth = 2;
    context.stroke();
  });
}

function updateFeedEfficiencyPreview() {
  const batch = data.batches.find(item => item.id === $("#entry-batch").value) || activeBatch();
  const feedEfficiency = batch ? getBatchStats(batch).feedEfficiency : null;
  $("#entry-efficiency-preview").textContent = feedEfficiency !== null && feedEfficiency !== undefined ? feedEfficiency.toFixed(2) : "—";
}

function updateFeedConversionHint() {
  const batch = data.batches.find(item => item.id === $("#entry-batch").value);
  const hasBagWeight = Number(batch?.bagWeightKg) > 0;
  const feedInput = $("#entry-feed");
  feedInput.disabled = !hasBagWeight;
  $("#set-entry-bag-weight").hidden = !batch || hasBagWeight;
  $("#feed-conversion-hint").textContent = hasBagWeight
    ? `1 bag = ${Number(batch.bagWeightKg).toLocaleString()} kg · this entry: ${(Number(feedInput.value || 0) * Number(batch.bagWeightKg)).toLocaleString()} kg`
    : batch
      ? "Set this batch’s bag weight before recording feed in bags."
      : "Create a batch with a bag weight to record feed.";
}

function updateLiftingAverageWeight() {
  const birds = Number($("#lifting-birds").value);
  const weightKg = Number($("#lifting-weight").value);
  $("#lifting-average-weight").value = birds > 0 && weightKg > 0 && Number.isFinite(birds) && Number.isFinite(weightKg)
    ? (weightKg * 1000 / birds).toLocaleString(undefined, { maximumFractionDigits: 2 })
    : "";
}

function renderLiftings() {
  const totalBirds = data.liftings.reduce((sum, lifting) => sum + Number(lifting.birds || 0), 0);
  const totalWeightKg = data.liftings.reduce((sum, lifting) => sum + Number(lifting.weightKg || 0), 0);
  $("#lifting-total-birds").textContent = totalBirds.toLocaleString();
  $("#lifting-total-weight").textContent = `${totalWeightKg.toLocaleString(undefined, { maximumFractionDigits: 2 })} kg`;
  $("#lifting-average-weight-summary").textContent = totalBirds > 0
    ? `${(totalWeightKg * 1000 / totalBirds).toLocaleString(undefined, { maximumFractionDigits: 2 })} g`
    : "—";
  $("#lifting-count").textContent = `${data.liftings.length} ${data.liftings.length === 1 ? "entry" : "entries"}`;
  $("#lifting-entries").innerHTML = data.liftings.slice().sort((a, b) => b.date.localeCompare(a.date)).map(lifting => {
    const batch = data.batches.find(item => item.id === lifting.batchId);
    const averageWeightGrams = Number(lifting.birds) > 0 ? Number(lifting.weightKg) * 1000 / Number(lifting.birds) : 0;
    return `<tr><td>${prettyDate(lifting.date)}</td><td>${escapeHTML(batch?.name || "Batch removed")}</td><td>${escapeHTML(lifting.vehicle)}</td><td>${Number(lifting.birds).toLocaleString()}</td><td>${Number(lifting.weightKg).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>${averageWeightGrams.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td></tr>`;
  }).join("");
  $("#lifting-empty").classList.toggle("show", data.liftings.length === 0);
  const batch = data.batches.find(item => item.id === $("#lifting-batch").value);
  const availableBirds = batch ? getBatchStats(batch).liveBirds : null;
  $("#lifting-available-hint").textContent = batch
    ? `${availableBirds.toLocaleString()} birds currently available in this batch.`
    : "Create a batch before recording bird lifting.";
}

function renderReports() {
  const batch = data.batches.find(item => item.id === $("#report-batch").value);
  const stats = batch ? getBatchStats(batch) : null;
  $("#report-feed").textContent = stats
    ? `${stats.totalFeed.toLocaleString()} kg${stats.totalBags !== null ? ` · ${stats.totalBags.toLocaleString(undefined, { maximumFractionDigits: 2 })} bags` : ""}`
    : "—";
  $("#report-weight").textContent = stats?.latest ? Number(stats.currentWeight).toLocaleString() : "—";
  $("#report-feed-efficiency").textContent = stats && stats.feedEfficiency !== null ? stats.feedEfficiency.toFixed(2) : "—";
  $("#report-mortality").textContent = stats ? stats.mortality.toLocaleString() : "—";
  $("#report-mortality-rate").textContent = stats ? formatMortalityPercent(stats) : "birds recorded lost";
  $("#report-count").textContent = `${stats?.entries.length || 0} ${stats?.entries.length === 1 ? "entry" : "entries"}`;
  $("#report-entries").innerHTML = (stats?.entries || []).slice().reverse().map(entry => {
    const bags = entryBagCount(entry, batch);
    const feedText = bags === null
      ? `${Number(entry.feed).toLocaleString()} kg`
      : `${bags.toLocaleString(undefined, { maximumFractionDigits: 2 })} bags / ${Number(entry.feed).toLocaleString()} kg`;
    return `<tr><td>${prettyDate(entry.date)}</td><td>${feedText}</td><td>${Number(entry.water).toLocaleString()}</td><td>${entry.mortality}</td><td>${Number(entry.weight).toLocaleString()}</td><td>${escapeHTML([entry.medicine, entry.notes].filter(Boolean).join(" · ") || "—")}</td><td><button class="text-button" type="button" data-edit-entry="${escapeHTML(entry.id)}">Edit</button></td></tr>`;
  }).join("");
  $("#report-empty").classList.toggle("show", !stats?.entries.length);
}

function renderAll(preferredBatch) {
  syncBatchSelects(preferredBatch);
  renderDashboard();
  renderBatchManagement();
  renderLiftings();
  renderReports();
}

function renderBatchManagement() {
  const batch = data.batches.find(item => item.id === $("#manage-batch").value);
  $("#manage-batch-name").textContent = batch?.name || "No batch created";
  $("#manage-batch-birds").textContent = batch ? Number(batch.birds).toLocaleString() : "—";
  $("#manage-batch-weight").textContent = batch ? `${Number(batch.startWeight).toLocaleString()} g` : "—";
  $("#manage-batch-bag-weight").textContent = Number(batch?.bagWeightKg) > 0 ? `${Number(batch.bagWeightKg).toLocaleString()} kg` : "Not set";
}

function navigate(viewId) {
  if (!$("#" + viewId)) return;
  activeView = viewId;
  $$(".view").forEach(view => view.classList.toggle("active-view", view.id === viewId));
  $$(".nav-link").forEach(link => link.classList.toggle("active", link.dataset.view === viewId));
  const labels = { dashboard: "Overview", "daily-entry": "Daily entry", reports: "Batch reports", batches: "Batch management", lifting: "Bird lifting" };
  $("#current-section").textContent = labels[viewId] || "Overview";
  $("#sidebar").classList.remove("open");
  history.replaceState(null, "", `#${viewId}`);
  if (viewId === "reports") renderReports();
  if (viewId === "batches") renderBatchManagement();
  if (viewId === "lifting") renderLiftings();
  if (viewId === "dashboard") renderDashboard();
}

function addBatch(event) {
  event.preventDefault();
  const name = $("#batch-name").value.trim();
  const birds = Number($("#batch-birds").value);
  const startWeight = Number($("#batch-start-weight").value);
  const bagWeightKg = Number($("#batch-bag-weight").value);
  if (!name || !Number.isInteger(birds) || birds < 1 || !Number.isFinite(startWeight) || startWeight < 0 || !Number.isFinite(bagWeightKg) || bagWeightKg <= 0) {
    showToast("Enter a batch name, valid bird count, starting weight, and bag weight.");
    return;
  }
  const batch = { id: makeId(), name, birds, startWeight, bagWeightKg, createdAt: todayISO() };
  data.batches.push(batch);
  if (!saveData(data)) {
    data.batches.pop();
    return;
  }
  $("#batch-form").reset();
  $("#batch-dialog").close();
  renderAll(batch.id);
  showToast("Batch created.");
}

function openBagWeightDialog(batchId) {
  const batch = data.batches.find(item => item.id === batchId);
  if (!batch) return;
  bagWeightBatchId = batch.id;
  $("#legacy-bag-weight").value = Number(batch.bagWeightKg) > 0 ? batch.bagWeightKg : "";
  $("#bag-weight-dialog").showModal();
}

function saveBagWeight(event) {
  event.preventDefault();
  const batch = data.batches.find(item => item.id === bagWeightBatchId);
  const bagWeightKg = Number($("#legacy-bag-weight").value);
  if (!batch || !Number.isFinite(bagWeightKg) || bagWeightKg <= 0) {
    $("#bag-weight-feedback").textContent = "Enter a bag weight greater than zero.";
    return;
  }
  const previousWeight = batch.bagWeightKg;
  batch.bagWeightKg = bagWeightKg;
  if (!saveData(data)) {
    batch.bagWeightKg = previousWeight;
    return;
  }
  $("#bag-weight-dialog").close();
  bagWeightBatchId = null;
  renderAll(batch.id);
  showToast("Bag weight saved. Existing feed totals are shown as equivalent bags.");
}

function startEditingEntry(entryId) {
  const entry = data.entries.find(item => item.id === entryId);
  if (!entry) {
    showToast("That entry could not be found.");
    return;
  }
  const batch = data.batches.find(item => item.id === entry.batchId);
  if (!Number(batch?.bagWeightKg)) {
    openBagWeightDialog(entry.batchId);
    $("#bag-weight-feedback").textContent = "Set a bag weight before editing feed for this older batch.";
    return;
  }
  editingEntryId = entry.id;
  renderAll(entry.batchId);
  $("#entry-date").value = entry.date;
  $("#entry-batch").value = entry.batchId;
  $("#entry-feed").value = entryBagCount(entry, batch).toFixed(6);
  $("#entry-water").value = entry.water;
  $("#entry-mortality").value = entry.mortality;
  $("#entry-weight").value = entry.weight;
  $("#entry-medicine").value = entry.medicine || "";
  $("#entry-notes").value = entry.notes || "";
  $("#entry-submit-label").textContent = "Update daily entry";
  $("#cancel-edit-entry").hidden = false;
  $("#entry-feedback").textContent = "Editing a saved entry.";
  updateFeedConversionHint();
  updateFeedEfficiencyPreview();
  navigate("daily-entry");
}

function cancelEditingEntry() {
  editingEntryId = null;
  $("#entry-form").reset();
  $("#entry-date").value = todayISO();
  $("#entry-mortality").value = "0";
  $("#entry-feed").value = "";
  $("#entry-submit-label").textContent = "Save daily entry";
  $("#cancel-edit-entry").hidden = true;
  $("#entry-feedback").textContent = "";
  renderAll();
}

function deleteSelectedBatch() {
  const batch = data.batches.find(item => item.id === $("#manage-batch").value);
  if (!batch) return;
  const entryCount = data.entries.filter(entry => entry.batchId === batch.id).length;
  const liftingCount = data.liftings.filter(lifting => lifting.batchId === batch.id).length;
  const entryText = entryCount === 1 ? "1 daily entry" : `${entryCount} daily entries`;
  const liftingText = liftingCount === 1 ? "1 lifting record" : `${liftingCount} lifting records`;
  if (!window.confirm(`Delete "${batch.name}", its ${entryText}, and its ${liftingText}? This cannot be undone.`)) return;

  const previousBatches = data.batches;
  const previousEntries = data.entries;
  const previousLiftings = data.liftings;
  data.batches = data.batches.filter(item => item.id !== batch.id);
  data.entries = data.entries.filter(entry => entry.batchId !== batch.id);
  data.liftings = data.liftings.filter(lifting => lifting.batchId !== batch.id);
  if (!saveData(data)) {
    data.batches = previousBatches;
    data.entries = previousEntries;
    data.liftings = previousLiftings;
    return;
  }
  if (editingEntryId && !data.entries.some(entry => entry.id === editingEntryId)) cancelEditingEntry();
  renderAll(data.batches[0]?.id);
  showToast("Batch and its entries deleted.");
}

function saveEntry(event) {
  event.preventDefault();
  const batchId = $("#entry-batch").value;
  const batch = data.batches.find(item => item.id === batchId);
  const editingIndex = editingEntryId ? data.entries.findIndex(item => item.id === editingEntryId) : -1;
  if (editingEntryId && editingIndex < 0) {
    $("#entry-feedback").textContent = "This saved entry is no longer available. Cancel and try again.";
    return;
  }
  const bags = Number($("#entry-feed").value);
  const bagWeightKg = Number(batch?.bagWeightKg);
  const previousBags = editingIndex >= 0 ? entryBagCount(data.entries[editingIndex], batch) : null;
  const entry = {
    id: editingEntryId || makeId(),
    batchId,
    date: $("#entry-date").value,
    bags,
    feed: editingIndex >= 0 && Math.abs(bags - previousBags) < 0.000001
      ? Number(data.entries[editingIndex].feed)
      : bags * bagWeightKg,
    water: Number($("#entry-water").value),
    mortality: Number($("#entry-mortality").value),
    weight: Number($("#entry-weight").value),
    medicine: $("#entry-medicine").value.trim(),
    notes: $("#entry-notes").value.trim()
  };
  const otherEntries = data.entries.filter(item => item.id !== entry.id && item.batchId === batchId);
  const otherMortality = otherEntries.reduce((sum, item) => sum + Number(item.mortality || 0), 0);
  if (!batch || !Number.isFinite(bagWeightKg) || bagWeightKg <= 0 || !entry.date || [entry.bags, entry.feed, entry.water, entry.mortality, entry.weight].some(value => !Number.isFinite(value) || value < 0)) {
    $("#entry-feedback").textContent = "Check your batch, date, and number fields.";
    return;
  }
  const liftedBirds = batchLiftings(batchId).reduce((sum, lifting) => sum + Number(lifting.birds || 0), 0);
  if (entry.mortality + otherMortality + liftedBirds > Number(batch.birds)) {
    $("#entry-feedback").textContent = "Mortality and bird lifting cannot exceed the batch’s starting bird count.";
    return;
  }
  const previousEntry = editingIndex >= 0 ? data.entries[editingIndex] : null;
  if (editingIndex >= 0) data.entries[editingIndex] = entry;
  else data.entries.push(entry);
  if (!saveData(data)) {
    if (editingIndex >= 0) data.entries[editingIndex] = previousEntry;
    else data.entries.pop();
    return;
  }
  const wasEditing = Boolean(editingEntryId);
  editingEntryId = null;
  $("#entry-form").reset();
  $("#entry-date").value = todayISO();
  $("#entry-feed").value = "";
  $("#entry-mortality").value = "0";
  $("#entry-submit-label").textContent = "Save daily entry";
  $("#cancel-edit-entry").hidden = true;
  $("#entry-feedback").textContent = wasEditing ? "Updated on this device." : "Saved to this device.";
  renderAll(batchId);
  showToast(wasEditing ? "Daily entry updated." : "Daily entry saved.");
}

function saveLifting(event) {
  event.preventDefault();
  const batchId = $("#lifting-batch").value;
  const batch = data.batches.find(item => item.id === batchId);
  const lifting = {
    id: makeId(),
    batchId,
    date: $("#lifting-date").value,
    vehicle: $("#lifting-vehicle").value.trim(),
    birds: Number($("#lifting-birds").value),
    weightKg: Number($("#lifting-weight").value)
  };
  const stats = batch ? getBatchStats(batch) : null;
  if (!batch || !lifting.date || !lifting.vehicle || !Number.isInteger(lifting.birds) || lifting.birds < 1 || !Number.isFinite(lifting.weightKg) || lifting.weightKg <= 0) {
    $("#lifting-feedback").textContent = "Enter a date, batch, vehicle number, whole bird count, and positive total weight.";
    return;
  }
  if (!stats || lifting.birds > stats.liveBirds) {
    $("#lifting-feedback").textContent = `Only ${stats?.liveBirds || 0} birds are currently available in this batch.`;
    return;
  }
  data.liftings.push(lifting);
  if (!saveData(data)) {
    data.liftings.pop();
    return;
  }
  $("#lifting-form").reset();
  $("#lifting-date").value = todayISO();
  updateLiftingAverageWeight();
  $("#lifting-batch").value = batchId;
  $("#lifting-feedback").textContent = "Saved on this device.";
  renderAll(batchId);
  showToast(`${lifting.birds.toLocaleString()} birds recorded as lifted.`);
}

function csvEscape(value) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadCSV(entries, filename) {
  const rows = [["Date", "Batch", "Feed (bags)", "Feed (kg)", "Water (L)", "Mortality", "Average weight (g)", "Medicine", "Notes"]];
  entries.forEach(entry => {
    const batch = data.batches.find(item => item.id === entry.batchId);
    rows.push([entry.date, batch?.name || "", entryBagCount(entry, batch) ?? "", entry.feed, entry.water, entry.mortality, entry.weight, entry.medicine, entry.notes]);
  });
  const blob = new Blob([rows.map(row => row.map(csvEscape).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportData() {
  downloadCSV(data.entries, "flockwise-records.csv");
}

function initialize() {
  $("#weekday").textContent = new Date().toLocaleDateString(undefined, { weekday: "long" }).toUpperCase();
  $("#header-date").textContent = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  $("#pretty-date").textContent = new Date().toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
  $("#entry-date").value = todayISO();
  $("#lifting-date").value = todayISO();
  try {
    sessionStorage.removeItem(LEGACY_GEMINI_KEY_STORAGE);
  } catch (error) {
    console.warn("Could not clear the unused Gemini API key.", error);
  }
  try {
    localStorage.removeItem(LEGACY_GEMINI_CONFIG_STORAGE);
  } catch (error) {
    console.warn("Could not clear the unused Gemini settings.", error);
  }
  syncBatchSelects();
  renderAll();

  document.addEventListener("click", event => {
    const nav = event.target.closest("[data-view]");
    if (nav) {
      event.preventDefault();
      navigate(nav.dataset.view);
      return;
    }
    const go = event.target.closest("[data-go]");
    if (go) navigate(go.dataset.go);
  });
  $("#active-batch").addEventListener("change", () => renderAll($("#active-batch").value));
  $("#manage-batch").addEventListener("change", () => renderAll($("#manage-batch").value));
  $("#lifting-batch").addEventListener("change", () => renderLiftings());
  $("#lifting-birds").addEventListener("input", updateLiftingAverageWeight);
  $("#lifting-weight").addEventListener("input", updateLiftingAverageWeight);
  $("#entry-batch").addEventListener("change", () => {
    updateFeedConversionHint();
    updateFeedEfficiencyPreview();
  });
  $("#entry-feed").addEventListener("input", updateFeedConversionHint);
  $("#report-batch").addEventListener("change", renderReports);
  $("#entry-form").addEventListener("submit", saveEntry);
  $("#lifting-form").addEventListener("submit", saveLifting);
  $("#login-form").addEventListener("submit", signIn);
  $("#logout-button").addEventListener("click", signOut);
  $("#cancel-edit-entry").addEventListener("click", cancelEditingEntry);
  $("#report-entries").addEventListener("click", event => {
    const editButton = event.target.closest("[data-edit-entry]");
    if (editButton) startEditingEntry(editButton.dataset.editEntry);
  });
  $("#add-batch-button").addEventListener("click", () => {
    if (typeof $("#batch-dialog").showModal === "function") $("#batch-dialog").showModal();
  });
  $("#set-entry-bag-weight").addEventListener("click", () => openBagWeightDialog($("#entry-batch").value));
  $("#batch-form").addEventListener("submit", addBatch);
  $("#bag-weight-form").addEventListener("submit", saveBagWeight);
  $("#close-bag-weight-dialog").addEventListener("click", () => $("#bag-weight-dialog").close());
  $("#delete-batch-button").addEventListener("click", deleteSelectedBatch);
  $("#menu-button").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
  $("#export-data").addEventListener("click", exportData);
  $("#export-report").addEventListener("click", () => {
    const batchId = $("#report-batch").value;
    downloadCSV(batchEntries(batchId), "flockwise-batch-report.csv");
  });
  window.addEventListener("resize", () => {
    if (activeView === "dashboard") drawChart(getBatchStats(activeBatch() || { id: "" }).entries, activeBatch()?.startWeight || 0);
  });
  window.addEventListener("storage", event => {
    if (event.key && event.key !== STORAGE_KEY) return;
    data = loadData();
    renderAll();
  });
  window.addEventListener("online", () => {
    if (cloudSyncDirty) scheduleCloudSync();
    else refreshCloudFarmData().catch(error => {
      console.error("Could not refresh farm data after reconnecting.", error);
      setSyncStatus("Cloud connection unavailable", "Local data is safe; waiting to reconnect");
    });
  });
  window.addEventListener("offline", () => {
    if (cloudSyncReady) setSyncStatus("Offline", "Changes are saved locally and will sync later");
  });
  window.addEventListener("focus", () => {
    refreshCloudFarmData().catch(error => {
      console.error("Could not refresh farm data when the app regained focus.", error);
      setSyncStatus("Cloud connection unavailable", "Local data is safe; waiting to reconnect");
    });
  });
  const initialView = location.hash.slice(1);
  if (initialView && $("#" + initialView)?.classList.contains("view")) navigate(initialView);
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("./service-worker.js").catch(error => console.warn("Offline support could not be enabled.", error));
  }
  initializeCloudAuth().catch(error => {
    console.error("Could not initialize cloud authentication.", error);
    $("#auth-feedback").textContent = `Cloud sign-in could not start: ${error.message}`;
  });
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  $("#install-button").hidden = false;
});

$("#install-button").addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $("#install-button").hidden = true;
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  $("#install-button").hidden = true;
});

initialize();
