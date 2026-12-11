"use strict";

/* ==========================================================================
   AgriSky Share — front end logic
   COM682 Cloud Native Development · Coursework 2
   Jihaoyu Yang · B01089318

   Five REST endpoints, all hosted on Azure Logic Apps (Consumption):
     IUPS   POST   /images                     multipart  -> Blob + Cosmos document
     RAI    GET    /images?farmId&top&offset   list      -> JSON array
     RIPS   GET    /images/{farmId}/{id}       one       -> JSON document
     UIPS   PUT    /images/{farmId}/{id}       metadata  -> JSON document
     DIPS   DELETE /images/{farmId}/{id}       delete    -> JSON

   Everything below talks to those five URIs and nothing else.
   ========================================================================== */

/* --------------------------------------------------------------------------
   1. CONFIG — the only block you must edit before deploying
   -------------------------------------------------------------------------- */

const CONFIG = {
  // Storage account that holds the images (the second one in the CW1 design).
  blobBase: "https://stimgb01089318.blob.core.windows.net",
  container: "droneimages",

  // Login is out of scope for CW2; these values are written into every record.
  userId: 12,
  userName: "A. Patel",

  // Farms and field/crop vocabularies shown in the pickers.
  farms: ["farm-017", "farm-021", "farm-034"],
  fields: ["north-barley-03", "south-wheat-01", "east-meadow-02", "west-turnip-04"],
  crops: ["winter barley", "winter wheat", "grass ley", "oilseed rape"],

  // --- The five Logic App trigger URLs -------------------------------------
  // base: everything up to (and NOT including) the {farmId}/{id} path params.
  // tail: the query string that follows the path params, usually
  //       "?api-version=2016-10-01&sp=...&sv=1.0&sig=..."
  // If you paste a URL that still contains %7BfarmId%7D, the code strips it.
  iups: { base: "https://prod-18.germanywestcentral.logic.azure.com:443/workflows/85cbe481b31f4ece9d091bcede615605/triggers/When_an_HTTP_request_is_received/paths/invoke", tail: "?api-version=2016-10-01&sp=%2Ftriggers%2FWhen_an_HTTP_request_is_received%2Frun&sv=1.0&sig=REPLACE_WITH_SAS_SIGNATURE" },
  rai:  { base: "https://prod-23.germanywestcentral.logic.azure.com:443/workflows/b431c161ee50464681b7e4f783bd5d43/triggers/When_an_HTTP_request_is_received/paths/invoke", tail: "?api-version=2016-10-01&sp=%2Ftriggers%2FWhen_an_HTTP_request_is_received%2Frun&sv=1.0&sig=REPLACE_WITH_SAS_SIGNATURE" },
  rips: { base: "https://prod-15.germanywestcentral.logic.azure.com:443/workflows/19b899af0511468e84eba3f5d58c5e32/triggers/When_an_HTTP_request_is_received/paths/invoke", tail: "?api-version=2016-10-01&sp=%2Ftriggers%2FWhen_an_HTTP_request_is_received%2Frun&sv=1.0&sig=REPLACE_WITH_SAS_SIGNATURE" },
  uips: { base: "https://prod-24.germanywestcentral.logic.azure.com:443/workflows/ca7d4f594e014e7d880fec5de757fdd9/triggers/When_an_HTTP_request_is_received/paths/invoke", tail: "?api-version=2016-10-01&sp=%2Ftriggers%2FWhen_an_HTTP_request_is_received%2Frun&sv=1.0&sig=REPLACE_WITH_SAS_SIGNATURE" },
  dips: { base: "https://prod-14.germanywestcentral.logic.azure.com:443/workflows/3359eb44128e4cff829d6ad010e3e510/triggers/When_an_HTTP_request_is_received/paths/invoke", tail: "?api-version=2016-10-01&sp=%2Ftriggers%2FWhen_an_HTTP_request_is_received%2Frun&sv=1.0&sig=REPLACE_WITH_SAS_SIGNATURE" },

  // --- Optional advanced features ------------------------------------------
  thumbnails: true,               // Function App resizes on upload; gallery loads thumbs
  thumbnailFn: "",                // https://agrisky-fn.azurewebsites.net/api/thumbnail?code=...
  translateFn: "https://fn-agrisky-b01089318.azurewebsites.net/api/translate?code=REPLACE_WITH_FUNCTION_KEY",
  qna: {
    endpoint: "",                 // https://agrisky-lang.cognitiveservices.azure.com
    key: "",                      // Language resource key
    project: "agrisky-help",
    deployment: "production"
  },

  fetchLimit: 100,                // RAI page size requested on load
  pageSize: 9,                    // cards per page in the browser
  uploadConcurrency: 4            // parallel POSTs, matches the CW1 design
};

/* --------------------------------------------------------------------------
   2. State
   -------------------------------------------------------------------------- */

const state = {
  farmId: CONFIG.farms[0],
  docs: [],
  filtered: [],
  page: 1,
  filters: { field: "", crop: "", from: "", to: "" },
  queue: [],
  active: 0,
  uploading: false,
  editing: null,
  refreshTimer: null
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* --------------------------------------------------------------------------
   3. Small helpers
   -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripTemplate(url) {
  // Trigger URLs often contain the encoded path template, e.g. /images/%7BfarmId%7D/%7Bid%7D
  return String(url || "").replace(/%7B[^%]*?%7D/gi, "").replace(/\{[^}]*\}/g, "");
}

function endpointUrl(ep) {
  return stripTemplate(ep.base) + (ep.tail || "");
}

function itemUrl(ep, farmId, id) {
  const base = stripTemplate(ep.base).replace(/\/+$/, "");
  return base + "/" + encodeURIComponent(farmId) + "/" + encodeURIComponent(id) + (ep.tail || "");
}

function listUrl(farmId) {
  const base = stripTemplate(CONFIG.rai.base).replace(/\/+$/, "");
  const tail = CONFIG.rai.tail || "";
  const query = "?farmId=" + encodeURIComponent(farmId) +
                "&top=" + CONFIG.fetchLimit +
                "&offset=0";
  const suffix = tail ? (tail.charAt(0) === "?" ? "&" + tail.slice(1) : "&" + tail) : "";
  return base + query + suffix;
}

function formatDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
         "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function toast(message, isError) {
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " is-error" : "");
  el.textContent = message;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

/* --------------------------------------------------------------------------
   4. HTTP layer
   -------------------------------------------------------------------------- */

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (networkError) {
    throw new Error("network error — check the URL and CORS: " + networkError.message);
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try { payload = JSON.parse(text); } catch (_) { payload = text; }
  }

  if (!response.ok) {
    const detail = payload && (payload.error || payload.message)
      ? (payload.error || payload.message)
      : text.slice(0, 160);
    throw new Error("HTTP " + response.status + (detail ? " — " + detail : ""));
  }
  return payload;
}

function unwrapDocuments(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const keys = ["documents", "Documents", "value", "items", "results", "body"];
  for (const key of keys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === "object") {
      const nested = unwrapDocuments(candidate);
      if (nested.length) return nested;
    }
  }
  return [];
}

function imageUrl(doc) {
  const base = CONFIG.blobBase.replace(/\/+$/, "");
  if (!doc || !doc.filePath) return "";
  const path = String(doc.filePath);
  return /^https?:\/\//i.test(path) ? path : base + (path.charAt(0) === "/" ? path : "/" + path);
}

function thumbnailUrl(doc) {
  if (!CONFIG.thumbnails) return imageUrl(doc);
  const base = CONFIG.blobBase.replace(/\/+$/, "");
  const name = String(doc.filePath || "").split("/").pop();
  return base + "/" + CONFIG.container + "/thumbs/" +
    encodeURIComponent(doc.pk || state.farmId) + "/" + name;
}

/* --------------------------------------------------------------------------
   5. Gallery
   -------------------------------------------------------------------------- */

async function loadDocs() {
  $("#gallery").innerHTML = Array.from({ length: 6 }, () => '<div class="skeleton"></div>').join("");
  $("#emptyState").hidden = true;
  $("#pager").hidden = true;

  try {
    const payload = await request(listUrl(state.farmId), { method: "GET" });
    state.docs = unwrapDocuments(payload);
    applyFilters();
  } catch (error) {
    $("#gallery").innerHTML = "";
    $("#emptyState").hidden = false;
    $("#emptyFarm").textContent = state.farmId;
    $(".empty h2").textContent = "Could not load the gallery";
    $(".empty p").innerHTML = "RAI returned: <code>" + escapeHtml(error.message) + "</code>";
    toast("RAI failed: " + error.message, true);
  }
}

function applyFilters() {
  const f = state.filters;
  state.filtered = state.docs.filter((doc) => {
    if (f.field && String(doc.fieldID || "") !== f.field) return false;
    if (f.crop && String(doc.cropType || "") !== f.crop) return false;
    const day = String(doc.capturedAt || "").slice(0, 10);
    if (f.from && day && day < f.from) return false;
    if (f.to && day && day > f.to) return false;
    return true;
  });
  state.page = 1;
  render();
}

function render() {
  const total = state.filtered.length;
  const pageSize = CONFIG.pageSize;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (state.page > pages) state.page = pages;

  const start = (state.page - 1) * pageSize;
  const slice = state.filtered.slice(start, start + pageSize);

  $("#gallery").innerHTML = slice.map(cardHtml).join("");
  $("#resultCount").textContent = total + (total === 1 ? " image" : " images");
  $("#emptyState").hidden = total !== 0;
  $("#pager").hidden = pages <= 1;
  $("#pagerInfo").textContent = state.page + " / " + pages;

  if (!total) {
    const hasFilters = Object.values(state.filters).some(Boolean);
    $(".empty h2").textContent = hasFilters ? "No images match these filters" : "No images for this farm yet";
    $(".empty p").innerHTML = hasFilters
      ? "Clear the filters to see the whole farm."
      : "Upload a survey batch to start the gallery for <strong>" + escapeHtml(state.farmId) + "</strong>.";
    $("#emptyFarm").textContent = state.farmId;
  }

  fillDatalists();
}

function cardHtml(doc) {
  const tags = (doc.tags || []).slice(0, 3)
    .map((tag) => '<span class="tag">' + escapeHtml(tag) + '</span>').join("");
  const sensor = typeof doc.sensor === "string"
    ? doc.sensor
    : (doc.sensor && doc.sensor.type ? doc.sensor.type : "RGB");
  const badge = doc.fileName && /\.(png)$/i.test(doc.fileName) ? "PNG" : sensor;

  return '' +
    '<article class="card" data-id="' + escapeHtml(doc.id) + '">' +
      '<div class="card-thumb">' +
        '<img src="' + escapeHtml(thumbnailUrl(doc)) + '" ' +
             'onerror="this.onerror=null;this.src=this.dataset.full" ' +
             'alt="' + escapeHtml(doc.fileName || "drone image") + '" loading="lazy" ' +
             'data-full="' + escapeHtml(imageUrl(doc)) + '">' +
        '<span class="card-badge">' + escapeHtml(badge) + '</span>' +
      '</div>' +
      '<div class="card-body">' +
        '<span class="card-title" title="' + escapeHtml(doc.fileName) + '">' + escapeHtml(doc.fileName || "(unnamed)") + '</span>' +
        '<span class="card-sub">' + escapeHtml(doc.fieldID || "unassigned field") + ' · ' + escapeHtml(doc.cropType || "unknown crop") + '</span>' +
        '<span class="card-meta">' + formatDate(doc.capturedAt) + ' · ' + sizeLabel(doc.sizeBytes) + '</span>' +
        (tags ? '<div class="card-tags">' + tags + '</div>' : "") +
      '</div>' +
      '<div class="card-actions">' +
        '<button class="btn btn-ghost btn-sm" data-action="view" type="button">View</button>' +
        '<button class="btn btn-ghost btn-sm" data-action="edit" type="button">Edit</button>' +
        '<button class="btn btn-ghost btn-sm" data-action="delete" type="button">Delete</button>' +
      '</div>' +
    '</article>';
}

function sizeLabel(bytes) {
  const n = Number(bytes || 0);
  if (!n) return "—";
  if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

function fillDatalists() {
  const fields = new Set(CONFIG.fields);
  const crops = new Set(CONFIG.crops);
  state.docs.forEach((doc) => {
    if (doc.fieldID) fields.add(doc.fieldID);
    if (doc.cropType) crops.add(doc.cropType);
  });

  $("#fieldOptions").innerHTML = Array.from(fields).map((v) => '<option value="' + escapeHtml(v) + '">').join("");
  $("#cropOptions").innerHTML = Array.from(crops).map((v) => '<option value="' + escapeHtml(v) + '">').join("");

  const fieldSelect = $("#filterField");
  const cropSelect = $("#filterCrop");
  const keepField = fieldSelect.value;
  const keepCrop = cropSelect.value;
  fieldSelect.innerHTML = '<option value="">All fields</option>' +
    Array.from(fields).map((v) => '<option>' + escapeHtml(v) + '</option>').join("");
  cropSelect.innerHTML = '<option value="">All crops</option>' +
    Array.from(crops).map((v) => '<option>' + escapeHtml(v) + '</option>').join("");
  fieldSelect.value = keepField;
  cropSelect.value = keepCrop;
}

/* --------------------------------------------------------------------------
   6. View / edit / delete
   -------------------------------------------------------------------------- */

function findDoc(id) {
  return state.docs.find((doc) => String(doc.id) === String(id));
}

async function openView(id) {
  const cached = findDoc(id);
  const dialog = $("#viewDialog");
  $("#viewTitle").textContent = cached ? cached.fileName : "Image";
  $("#viewImage").src = cached ? imageUrl(cached) : "";
  $("#viewCaption").textContent = cached ? imageUrl(cached) : "";
  $("#viewMeta").innerHTML = '<div><dt>Loading</dt><dd>RIPS…</dd></div>';
  dialog.showModal();

  try {
    const doc = await request(itemUrl(CONFIG.rips, state.farmId, id), { method: "GET" });
    const record = doc && doc.document ? doc.document : doc;
    $("#viewTitle").textContent = record.fileName || "Image";
    $("#viewImage").src = imageUrl(record);
    $("#viewCaption").textContent = imageUrl(record);
    $("#viewMeta").innerHTML = metaRows(record);
    // keep the list copy fresh in case the record changed
    const index = state.docs.findIndex((d) => String(d.id) === String(id));
    if (index >= 0) state.docs[index] = record;
  } catch (error) {
    $("#viewMeta").innerHTML = '<div><dt>RIPS</dt><dd>' + escapeHtml(error.message) + '</dd></div>';
    toast("RIPS failed: " + error.message, true);
  }
}

function metaRows(record) {
  const rows = [
    ["id", record.id],
    ["farm (pk)", record.pk],
    ["file", record.fileName],
    ["field", record.fieldID],
    ["crop", record.cropType],
    ["captured", record.capturedAt],
    ["sensor", typeof record.sensor === "string"
      ? record.sensor
      : (record.sensor
        ? [record.sensor.type, record.sensor.resolution, record.sensor.altitudeM ? record.sensor.altitudeM + " m" : ""]
            .filter(Boolean).join(" · ")
        : "")],
    ["gps", record.gps ? (record.gps.lat + ", " + record.gps.lon) : ""],
    ["size", sizeLabel(record.sizeBytes) + " · " + (record.contentType || "")],
    ["uploaded by", (record.userName || "") + " (id " + (record.userID || "") + ")"],
    ["uploaded", record.uploadedAt],
    ["updated", record.updatedAt],
    ["tags", (record.tags || []).join(", ")],
    ["notes", record.notes],
    ["blob path", record.filePath]
  ];
  return rows
    .filter((row) => row[1] !== undefined && row[1] !== null && row[1] !== "")
    .map((row) => '<div><dt>' + escapeHtml(row[0]) + '</dt><dd>' + escapeHtml(row[1]) + '</dd></div>')
    .join("");
}

function openEdit(id) {
  const doc = findDoc(id);
  if (!doc) return;
  state.editing = id;
  $("#editSubtitle").textContent = doc.fileName + " — metadata only, the image is immutable.";
  $("#editField").value = doc.fieldID || "";
  $("#editCrop").value = doc.cropType || "";
  $("#editCaptured").value = toLocalInput(doc.capturedAt);
  $("#editTags").value = (doc.tags || []).join(", ");
  $("#editNotes").value = doc.notes || "";
  $("#editStatus").textContent = "";
  $("#translateOut").textContent = "";
  $("#translateRow").hidden = !CONFIG.translateFn;
  $("#editDialog").showModal();
}

async function saveEdit() {
  const id = state.editing;
  if (!id) return;

  const body = {
    fieldID: $("#editField").value.trim(),
    cropType: $("#editCrop").value.trim(),
    tags: $("#editTags").value.split(",").map((t) => t.trim()).filter(Boolean),
    notes: $("#editNotes").value.trim()
  };
  const captured = $("#editCaptured").value;
  if (captured) {
    const parsed = new Date(captured);
    if (!isNaN(parsed.getTime())) body.capturedAt = parsed.toISOString();
  }

  const button = $("#saveEdit");
  button.disabled = true;
  $("#editStatus").textContent = "Saving…";

  try {
    await request(itemUrl(CONFIG.uips, state.farmId, id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    $("#editDialog").close();
    toast("Metadata updated");
    await loadDocs();
  } catch (error) {
    $("#editStatus").textContent = "Failed: " + error.message;
    toast("UIPS failed: " + error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function deleteImage(id) {
  const doc = findDoc(id);
  const label = doc ? doc.fileName : id;
  if (!window.confirm("Delete " + label + "?\n\nThe blob and its metadata record are both removed.")) return;

  try {
    await request(itemUrl(CONFIG.dips, state.farmId, id), { method: "DELETE" });
    toast("Deleted " + label);
    await loadDocs();
  } catch (error) {
    toast("DIPS failed: " + error.message, true);
  }
}

/* --------------------------------------------------------------------------
   7. Upload queue
   -------------------------------------------------------------------------- */

function addFiles(fileList) {
  const field = $("#upField").value;
  const crop = $("#upCrop").value;
  const date = $("#upDate").value;
  const sensor = $("#upSensor").value;

  Array.from(fileList).forEach((file) => {
    state.queue.push({
      key: Math.random().toString(36).slice(2),
      file: file,
      field: field,
      crop: crop,
      date: date,
      sensor: sensor,
      progress: 0,
      state: "queued",
      tries: 0,
      message: ""
    });
  });

  renderQueue();
}

function renderQueue() {
  const list = $("#queue");
  const total = state.queue.length;
  const done = state.queue.filter((q) => q.state === "done").length;
  const failed = state.queue.filter((q) => q.state === "failed").length;
  const retrying = state.queue.filter((q) => q.state === "retrying").length;

  $("#queueSummary").hidden = total === 0;
  $("#queueProgressText").textContent = done + " / " + total + " uploaded";
  $("#queueRetryText").textContent = retrying
    ? retrying + " retrying"
    : (failed ? failed + " failed" : "");

  list.innerHTML = state.queue.map(queueItemHtml).join("");
}

function queueItemHtml(item) {
  const labels = {
    queued: "Queued",
    uploading: item.progress + "%",
    retrying: "Retry " + item.tries,
    done: "Done",
    failed: "Failed"
  };
  const width = item.state === "done" ? 100 : item.progress;
  return '' +
    '<li class="queue-item" data-state="' + item.state + '" data-key="' + item.key + '">' +
      '<span class="queue-name" title="' + escapeHtml(item.file.name) + '">' + escapeHtml(item.file.name) + '</span>' +
      '<span class="queue-bar"><i style="width:' + width + '%"></i></span>' +
      '<span class="queue-state">' + escapeHtml(labels[item.state] || item.state) + '</span>' +
    '</li>';
}

function updateQueueItem(item) {
  const node = document.querySelector('.queue-item[data-key="' + item.key + '"]');
  if (!node) { renderQueue(); return; }
  node.setAttribute("data-state", item.state);
  node.querySelector(".queue-bar > i").style.width = (item.state === "done" ? 100 : item.progress) + "%";
  node.querySelector(".queue-state").textContent =
    item.state === "uploading" ? item.progress + "%" :
    item.state === "retrying" ? "Retry " + item.tries :
    item.state.charAt(0).toUpperCase() + item.state.slice(1);
}

function startUpload() {
  if (state.uploading) return;
  const pending = state.queue.filter((q) => q.state === "queued" || q.state === "failed");
  if (!pending.length) {
    toast("Nothing queued — drop some images first", true);
    return;
  }
  pending.forEach((q) => { if (q.state === "failed") { q.state = "queued"; q.tries = 0; } });
  state.uploading = true;
  $("#startUpload").disabled = true;
  $("#uploadHint").textContent = "Uploading up to " + CONFIG.uploadConcurrency + " files in parallel…";
  pump();
}

function pump() {
  while (state.active < CONFIG.uploadConcurrency) {
    const next = state.queue.find((q) => q.state === "queued");
    if (!next) break;
    state.active += 1;
    sendOne(next);
  }

  if (state.active === 0 && !state.queue.some((q) => q.state === "queued" || q.state === "retrying")) {
    finishUploads();
  }
}

function sendOne(item) {
  item.state = "uploading";
  item.progress = 0;
  updateQueueItem(item);

  const form = new FormData();
  form.append("File", item.file, item.file.name);
  form.append("FileName", item.file.name);
  form.append("userID", String(CONFIG.userId));
  form.append("userName", CONFIG.userName);
  form.append("farmID", state.farmId);
  form.append("fieldID", item.field);
  form.append("cropType", item.crop);
  form.append("capturedAt", item.date ? new Date(item.date + "T09:00:00Z").toISOString() : new Date().toISOString());
  form.append("sensorType", item.sensor);
  form.append("sizeBytes", String(item.file.size));
  form.append("contentType", item.file.type || "image/jpeg");
  form.append("notes", "");

  const xhr = new XMLHttpRequest();
  xhr.open("POST", endpointUrl(CONFIG.iups), true);

  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    // hold at 95% until the server answers: the Logic App still has work to do
    item.progress = Math.min(95, Math.round((event.loaded / event.total) * 100));
    updateQueueItem(item);
  };

  const settle = () => {
    state.active = Math.max(0, state.active - 1);
    pump();
  };

  xhr.onload = () => {
    if (xhr.status >= 200 && xhr.status < 300) {
      item.progress = 100;
      item.state = "done";
      item.message = "";
      updateQueueItem(item);
      scheduleRefresh();
      settle();
      return;
    }
    fail(item, "HTTP " + xhr.status + " " + (xhr.responseText || "").slice(0, 120));
    settle();
  };

  xhr.onerror = () => {
    fail(item, "network error");
    settle();
  };

  xhr.ontimeout = () => {
    fail(item, "timeout");
    settle();
  };

  xhr.send(form);
}

function fail(item, message) {
  item.tries += 1;
  item.message = message;
  if (item.tries <= 2) {
    item.state = "retrying";
    updateQueueItem(item);
    const backoff = 1200 * Math.pow(2, item.tries - 1) + Math.random() * 400;
    setTimeout(() => {
      item.state = "queued";
      updateQueueItem(item);
      pump();
    }, backoff);
    return;
  }
  item.state = "failed";
  updateQueueItem(item);
  toast(item.file.name + " failed: " + message, true);
}

function scheduleRefresh() {
  if (state.refreshTimer) return;
  state.refreshTimer = setTimeout(() => {
    state.refreshTimer = null;
    loadDocs();
  }, 900);
}

function finishUploads() {
  if (!state.uploading) return;
  state.uploading = false;
  $("#startUpload").disabled = false;
  const done = state.queue.filter((q) => q.state === "done").length;
  const failed = state.queue.filter((q) => q.state === "failed").length;
  $("#uploadHint").textContent = failed
    ? done + " uploaded, " + failed + " failed — retry or remove them."
    : "All " + done + " images uploaded.";
  toast(failed ? done + " uploaded, " + failed + " failed" : "Uploaded " + done + " images", Boolean(failed));
  loadDocs();
}

/* --------------------------------------------------------------------------
   8. Help (Custom Question Answering) — falls back to a local FAQ
   -------------------------------------------------------------------------- */

const LOCAL_FAQ = [
  [/how many|batch|limit/i, "A survey typically produces about 1,070 images (roughly 11 GB). The browser uploads four files at a time and retries failed files automatically, so a whole flight can be queued in one go."],
  [/format|jpeg|png|type/i, "JPEG and PNG are supported. Each file should stay under 40 MB; large orthomosaics and RAW files are out of scope for this version."],
  [/field|which field/i, "Each image belongs to one field within a farm. Field and crop are chosen before the upload or edited afterwards from the gallery."],
  [/delete|remove/i, "Delete removes both the blob and its metadata record. Deletion is permanent — there is no recycle bin in this version."],
  [/who|share|permission|access/i, "Farms are isolated by partition key: a query for farm-017 never returns another farm's records."],
  [/retention|keep|how long/i, "Images are kept for the season plus two years; a lifecycle policy archives older blobs to cool storage."]
];

async function askHelp() {
  const question = $("#helpQuestion").value.trim();
  if (!question) return;

  const answerBox = $("#helpAnswer");
  const answerText = $("#helpAnswerText");
  const confidence = $("#helpConfidence");
  answerBox.hidden = false;
  answerText.textContent = "Thinking…";
  confidence.textContent = "";

  if (!CONFIG.qna.endpoint || !CONFIG.qna.key) {
    const hit = LOCAL_FAQ.find((entry) => entry[0].test(question));
    answerText.textContent = hit ? hit[1] : "I could not match that question. Try asking about uploads, fields, formats or deletion.";
    confidence.textContent = "Local FAQ (deploy the QnA project and fill CONFIG.qna to use the Azure knowledge base).";
    return;
  }

  const url = CONFIG.qna.endpoint.replace(/\/+$/, "") +
    "/language/:query-knowledgebases?projectName=" + encodeURIComponent(CONFIG.qna.project) +
    "&api-version=2021-10-01&deploymentName=" + encodeURIComponent(CONFIG.qna.deployment);

  try {
    const payload = await request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Ocp-Apim-Subscription-Key": CONFIG.qna.key
      },
      body: JSON.stringify({
        question: question,
        top: 1,
        confidenceScoreThreshold: 0.15,
        includeUnstructuredSources: true
      })
    });
    const answer = payload && payload.answers && payload.answers[0];
    answerText.textContent = answer ? answer.answer : "No answer found in the knowledge base.";
    confidence.textContent = answer
      ? "Confidence " + Math.round((answer.confidenceScore || 0) * 100) + "% · source: " + (answer.source || "FAQ")
      : "";
  } catch (error) {
    answerText.textContent = "The help service did not answer: " + error.message;
  }
}

/* --------------------------------------------------------------------------
   9. Translate (optional third advanced feature)
   -------------------------------------------------------------------------- */

async function translateNotes() {
  const text = $("#editNotes").value.trim();
  if (!text || !CONFIG.translateFn) return;
  $("#translateOut").textContent = "Translating…";
  try {
    const payload = await request(CONFIG.translateFn, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text, to: "fr" })
    });
    $("#translateOut").textContent = payload.translation || "(no translation)";
  } catch (error) {
    $("#translateOut").textContent = "Translate failed: " + error.message;
  }
}

/* --------------------------------------------------------------------------
   10. Wiring
   -------------------------------------------------------------------------- */

function renderApiTable() {
  const rows = [
    ["IUPS", "POST", endpointUrl(CONFIG.iups)],
    ["RAI", "GET", listUrl(state.farmId)],
    ["RIPS", "GET", itemUrl(CONFIG.rips, state.farmId, "{id}")],
    ["UIPS", "PUT", itemUrl(CONFIG.uips, state.farmId, "{id}")],
    ["DIPS", "DELETE", itemUrl(CONFIG.dips, state.farmId, "{id}")]
  ];
  $("#apiTableBody").innerHTML = rows.map((row) =>
    '<tr><td>' + row[0] + '</td><td>' + row[1] + '</td><td>' +
      escapeHtml(row[2]).replace(/%7B/gi, "{").replace(/%7D/gi, "}") + '</td></tr>'
  ).join("");
}

function init() {
  // farm picker
  $("#farmSelect").innerHTML = CONFIG.farms.map((farm) =>
    '<option value="' + escapeHtml(farm) + '">' + escapeHtml(farm) + '</option>').join("");
  $("#farmSelect").value = state.farmId;
  $("#userChip").textContent = CONFIG.userName + " · agronomist";

  // upload pickers
  $("#upField").innerHTML = CONFIG.fields.map((v) => '<option>' + escapeHtml(v) + '</option>').join("");
  $("#upCrop").innerHTML = CONFIG.crops.map((v) => '<option>' + escapeHtml(v) + '</option>').join("");
  $("#upDate").value = new Date().toISOString().slice(0, 10);

  // events: farm + filters
  $("#farmSelect").addEventListener("change", (event) => {
    state.farmId = event.target.value;
    state.filters = { field: "", crop: "", from: "", to: "" };
    $("#filterField").value = "";
    $("#filterCrop").value = "";
    $("#filterFrom").value = "";
    $("#filterTo").value = "";
    loadDocs();
  });

  $("#applyFilters").addEventListener("click", () => {
    state.filters = {
      field: $("#filterField").value,
      crop: $("#filterCrop").value,
      from: $("#filterFrom").value,
      to: $("#filterTo").value
    };
    applyFilters();
  });

  $("#resetFilters").addEventListener("click", () => {
    state.filters = { field: "", crop: "", from: "", to: "" };
    $("#filterField").value = "";
    $("#filterCrop").value = "";
    $("#filterFrom").value = "";
    $("#filterTo").value = "";
    applyFilters();
  });

  $("#prevPage").addEventListener("click", () => {
    if (state.page > 1) { state.page -= 1; render(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  $("#nextPage").addEventListener("click", () => {
    const pages = Math.max(1, Math.ceil(state.filtered.length / CONFIG.pageSize));
    if (state.page < pages) { state.page += 1; render(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });

  // gallery delegation
  $("#gallery").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const card = button.closest(".card");
    if (!card) return;
    const id = card.getAttribute("data-id");
    const action = button.getAttribute("data-action");
    if (action === "view") openView(id);
    if (action === "edit") openEdit(id);
    if (action === "delete") deleteImage(id);
  });

  // broken image fallback: try the full-size blob once before giving up
  $("#gallery").addEventListener("error", (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    const full = img.getAttribute("data-full");
    if (full && img.src !== full && !img.dataset.retried) {
      img.dataset.retried = "1";
      img.src = full;
      return;
    }
    const thumb = img.closest(".card-thumb");
    if (thumb) thumb.classList.add("is-broken");
  }, true);

  // upload dialog
  $("#openUpload").addEventListener("click", () => {
    renderQueue();
    $("#uploadDialog").showModal();
  });
  $("#closeUpload").addEventListener("click", () => $("#uploadDialog").close());

  const dropzone = $("#dropzone");
  dropzone.addEventListener("click", () => $("#fileInput").click());
  dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); $("#fileInput").click(); }
  });
  $("#fileInput").addEventListener("change", (event) => {
    if (event.target.files.length) addFiles(event.target.files);
    event.target.value = "";
  });
  ["dragenter", "dragover"].forEach((name) =>
    dropzone.addEventListener(name, (event) => { event.preventDefault(); dropzone.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach((name) =>
    dropzone.addEventListener(name, (event) => { event.preventDefault(); dropzone.classList.remove("is-over"); }));
  dropzone.addEventListener("drop", (event) => {
    if (event.dataTransfer && event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
  });

  $("#startUpload").addEventListener("click", startUpload);
  $("#clearQueue").addEventListener("click", () => {
    state.queue = state.queue.filter((q) => q.state !== "done" && q.state !== "failed");
    renderQueue();
  });

  // edit dialog
  $("#saveEdit").addEventListener("click", saveEdit);
  $("#cancelEdit").addEventListener("click", () => $("#editDialog").close());
  $("#translateBtn").addEventListener("click", translateNotes);

  // help
  $("#helpBtn").addEventListener("click", () => $("#helpDialog").showModal());
  $("#askBtn").addEventListener("click", askHelp);
  $("#helpQuestion").addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); askHelp(); }
  });

  // api table
  $("#showApi").addEventListener("click", () => {
    renderApiTable();
    $("#apiDialog").showModal();
  });

  loadDocs();
}

document.addEventListener("DOMContentLoaded", init);
