// Remote store — user-owned cloud storage for diagrams (Google Drive first), with
// NO backend. Phase 1 (design now in Documentation/drive/sync-model.md): "Save to
// Google Drive" + "Open from Google Drive". The diagram lives in the END-USER's own
// Drive, owned by them; the developer's Cloud project is only the app's API identity
// (it stores nothing). Validated end-to-end by spike/gdrive-spike.html.
//
// Layering: this is a persistence sub-module. It READS the runtime context (`pctx`)
// that persistence.init() wires, exactly like share-orchestration.js — it never
// imports persistence.js back (keeps the dependency graph acyclic). Save/open reuse
// the SAME load pipeline as share/import: sanitizeGraphJSON → checkVersionWarning →
// onImport. The inline-URL + localStorage paths are untouched and remain the
// offline / signed-out / Drive-unavailable fallback.
//
// Google credentials are PUBLIC by design (the OAuth client id is public; the API
// key is referrer-locked to Drive+Picker, so a copy buys at most quota — never
// data). They are resolved per-origin below.

import { showToast, showError, buildModal, confirmModal } from '../feedback.js?v=1.29.2';
import { pctx } from './context.js?v=1.29.2';
import { driveFileName, driveBackupFileName, isBackupPrefixed, BACKUP_PREFIX, TEMPLATES_DRIVE_NAME, DGF_MIME, PICKER_MIMES, myDiagramsQuery } from './df-format.js?v=1.29.2';
import { listedFileNotOwned, sourceAccessLost, revisionMoved, upsertCopy, removeCopy, conflictActions, shouldFanOut, sortRevisions, revisionSizeLabel, healDecision, importsToUnflag, sharedSourcePushDecision, importedFileRole, isRecognizedDgfMaster, reconcileTabFileLinks, tabShareRole, sharedMasterDeleteDecision, revisionAuthorLabel, upstreamNoticeDecision, deadCopyDecision, reservedDriveFileIds, saveFailureText, heldSyncText, heldSaveText } from './drive-sync-logic.js?v=1.29.2';
import { newerHoldVersion } from './json-pipeline.js?v=1.29.2';   // when a load's dropped parts hold a tab's Drive saves
import { isInSlot, pickerBlockedInSlot, allowPickerInSlotForDev, silentRefreshDelay, shouldAutoConnect, tokenLoginHint, SLOT_PICKER_NOTE, SLOT_OPEN_IN_BROWSER, SLOT_OPEN_WITH_ROUTE } from './host-env.js?v=1.29.2';
import { countDiagramShapes, compareSemver, escHtml, formatRelativeTime, diffGraphs } from '../util.js?v=1.29.2';
import { noteError } from '../diagnostics.js?v=1.29.2';
import { isSessionHalted } from '../tabs/single-window.js?v=1.29.2';
import { holdUpdateReload } from '../update-reload.js?v=1.29.2';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
// `email` is requested SEPARATELY + lazily (incremental auth) — ONLY the first time someone uses
// "Organisation" sharing, so a normal connect / save / public / invite share never widens the
// consent screen. Non-sensitive basic scope.
const EMAIL_SCOPE = 'openid email';
const GIS_SRC  = 'https://accounts.google.com/gsi/client';
const GAPI_SRC = 'https://apis.google.com/js/api.js';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const API    = 'https://www.googleapis.com/drive/v3/files';

// Per-origin Google config. PROD is embedded (and meant to be) — fill it when the
// prod origin + referrer-locked key are registered (see Extended-Share doc §5).
// localhost embeds the DEV creds (below) so the feature works in every dev browser /
// incognito without per-browser seeding. Empty clientId ⇒ feature self-gates off.
const GOOGLE_CONFIG = Object.assign(Object.create(null), {
  // PROD creds — PUBLIC by design (client-side Google app, no secret used). Safety comes from the locks, not
  // secrecy: the OAuth client is restricted to the JS origin https://diagramforce.mateuszdabrowski.pl, and the
  // API key is HTTP-referrer-locked to the same + restricted to the Drive + Picker APIs. A copied value works
  // ONLY from this site and buys at most this project's free quota — it exposes no user data. The OAuth client
  // *secret* is NOT part of the GIS token flow and is deliberately NOT stored here. (Setup: Drive-Setup.md.)
  //
  // ONLY the prod creds are embedded. There is deliberately NO localhost/dev key in the shipped code. For local
  // Drive testing the creds come from a GITIGNORED `dev/dev-config.json` (loaded by ensureDriveConfig below) so they
  // work on localhost without being committed/shipped; fall back to per-browser localStorage. E2E seeds a placeholder.
  'diagramforce.mateuszdabrowski.pl': {
    clientId: '873718407054-pag1jhjql4f96l7u8vsv195uvadppfuf.apps.googleusercontent.com',
    apiKey: 'AIzaSyC56ShCUdPEll_aaMs0JjqDnOCBUWkS3wQ',
  },
  // Domain move (2026): the SAME creds are re-authorized for diagramforce.com in the Google console (added as an
  // OAuth JS origin + API-key HTTP-referrer, done 2026-07-19). Keyed by location.hostname, so Drive self-gates ON
  // automatically once the app is served from the new host. Dormant on the old host (its own key still resolves).
  'diagramforce.com': {
    clientId: '873718407054-pag1jhjql4f96l7u8vsv195uvadppfuf.apps.googleusercontent.com',
    apiKey: 'AIzaSyC56ShCUdPEll_aaMs0JjqDnOCBUWkS3wQ',
  },
});

// Dev creds loaded once from the gitignored dev/dev-config.json (localhost convenience). Held in memory only.
let _devConfig = null;
let _devConfigLoaded = false;
/** Load localhost dev Drive creds from the GITIGNORED `dev/dev-config.json` so `localhost` works WITHOUT per-browser
 *  localStorage seeding - while the file is never committed (gitignored) so it can't reach production. No-op on the
 *  prod origin (embedded creds) and when localStorage already has creds (E2E / manual). Idempotent. A missing file
 *  (prod, a fork, or a dev who never set it up) is FINE: a `fetch()` to a 404 is silent (unlike a <script>/import,
 *  it logs no console error), so Drive simply stays gated off. Call ONCE at startup, BEFORE the Drive UI reads
 *  isDriveConfigured(). See dev/dev-config.example.json. */
export async function ensureDriveConfig() {
  if (_devConfigLoaded) return;
  _devConfigLoaded = true;
  if (GOOGLE_CONFIG[location.hostname]?.clientId) return;   // prod: embedded creds, no file needed
  if (localStorage.getItem('df.gdrive.clientId')) return;   // already seeded (E2E placeholder / manual)
  try {
    const res = await fetch('dev/dev-config.json', { cache: 'no-store' });
    if (!res.ok) return;
    const c = await res.json();
    if (c && c.clientId && c.apiKey) _devConfig = { clientId: String(c.clientId), apiKey: String(c.apiKey) };
    allowPickerInSlotForDev(c?.slotPicker === true);   // try the Picker inside Slot from a dev build (host-env.js)
  } catch { /* file absent / blocked — leave Drive gated off */ }
}

function googleConfig() {
  const fixed = GOOGLE_CONFIG[location.hostname];
  if (fixed && fixed.clientId) return fixed;
  if (_devConfig) return _devConfig;   // gitignored dev/dev-config.json (loaded by ensureDriveConfig)
  // Final fallback — a dev key seeded per browser: localStorage.setItem('df.gdrive.clientId', '…'); …('…apiKey…', '…')
  return {
    clientId: localStorage.getItem('df.gdrive.clientId') || '',
    apiKey:   localStorage.getItem('df.gdrive.apiKey')   || '',
  };
}

/** Is Drive configured for this origin? Gates whether the menu items are shown. */
export function isDriveConfigured() {
  const { clientId, apiKey } = googleConfig();
  return !!(clientId && apiKey);
}

// ── lazy script loading (don't pull Google's SDKs for users who never use Drive) ──
const _scripts = new Map();
function loadScript(src) {
  if (_scripts.has(src)) return _scripts.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load ' + src));
    document.head.appendChild(s);
  });
  _scripts.set(src, p);
  return p;
}

// Prime the GIS SDK the moment a Drive sign-in becomes imminent (a Drive-intent UI opening). loadScript memoizes,
// so by the time the user's CLICK reaches getToken the script is already cached → getToken's `loadScript(...).then`
// resolves on a MICROTASK, which preserves the click's transient user-activation → the OAuth popup opens instead
// of being blocked. Without this, the FIRST sign-in of a page awaits a fresh <script> load INSIDE the click handler
// (a macrotask), the gesture is lost, and the popup is blocked (the Safari "first attempt fails, retry works"
// symptom). Fire-and-forget, never throws, no-op when Drive isn't configured for this origin.
export function preloadDriveAuth() {
  try { if (isDriveConfigured()) loadScript(GIS_SRC).catch(() => {}); } catch { /* never block UI */ }
}

// ── auth: GIS token client (client-side, no secret). ~1h tokens, no refresh. ──
let _tokenClient = null;
let _accessToken = null;
let _tokenExpiry = 0;
// Account pre-selection for the GIS popup. A Drive "Open with" launch names the account that owns the session
// (`state.userId` = the Google profile id, the ID-token `sub`), so passing it as GIS's `login_hint` PRE-SELECTS that
// account and skips the chooser - the per-tab sign-in becomes one frictionless click (CR). An unknown/invalid
// hint just falls back to the normal account chooser, so this is strictly additive. Inside Slot, with no Open with
// hint, the stored account is named instead (`tokenLoginHint`, host-env.js).
let _loginHint = null;
export function setLoginHint(h) { _loginHint = String(h || '').trim() || null; }
// Valid = present AND not within 30 s of its ~1 h expiry. Lets the UI show "sign in"
// proactively (red) instead of waiting for a save to fail and discover the dead token.
function tokenValid() { return !!_accessToken && Date.now() < _tokenExpiry - 30000; }

function getToken({ prompt = '', force = false } = {}) {
  const { clientId } = googleConfig();
  if (!clientId) return Promise.reject(new Error('Google Drive is not configured for this origin.'));
  // Reuse a still-valid token silently instead of re-invoking the GIS client every time (item 5): each
  // `requestAccessToken` can surface Google's account picker when several accounts are signed in, so an action
  // that calls getToken repeatedly (e.g. inviting N people -> N createPermission calls) kept popping the picker
  // even though we were already authenticated. Only a forced prompt (re-consent / account switch) skips the cache.
  // `force` bypasses the cache for the one caller that wants a NEW token while the old one is still valid: the
  // silent refresh inside Slot, which runs 60 s before expiry precisely so there is never a gap.
  if (!force && (prompt === '' || prompt === 'none') && tokenValid()) return Promise.resolve(_accessToken);
  // ONE request at a time. The GIS client is a singleton whose callbacks are reassigned per request, so a second
  // overlapping call took them over and the FIRST promise never settled - whatever awaited it (a save, a share) hung
  // for good (audit 2026-09-23). Overlapping callers now share the request in flight.
  if (_tokenInFlight) return _tokenInFlight;
  const req = requestToken({ prompt: connectPrompt(prompt) });
  _tokenInFlight = req;
  const clear = () => { if (_tokenInFlight === req) _tokenInFlight = null; };
  req.then(clear, clear);
  return req;
}
let _tokenInFlight = null;

/** Let the user CHOOSE the account on a connect, not on a re-auth. With `prompt: ''` Google signs straight into the
 *  browser's only signed-in Google account, so after Disconnect there was no way to pick a different one (reported
 *  twice, 2026-10-06). With no account on record - the first connect, or the one after Disconnect, which clears it -
 *  Google is asked for its chooser. The hourly re-auth has an account on record and stays one click. A login hint
 *  (a Drive "Open with" launch) already names the account, and 'none' / 'consent' callers keep what they asked for. */
function connectPrompt(prompt) {
  // Slot's tab IS one Google account's own session: the chooser only offered to sign a second identity into that
  // account's store (Slot's review, 2026-10-15). Google signs straight into the store's one session instead.
  if (prompt !== '' || _loginHint || isInSlot()) return prompt;
  let onRecord = true;   // storage unavailable (private mode): keep today's behaviour rather than a chooser every hour
  try { onRecord = !!localStorage.getItem(LS.account); } catch { /* private mode */ }
  return onRecord ? prompt : 'select_account';
}

function requestToken({ prompt = '' } = {}) {
  const { clientId } = googleConfig();
  return loadScript(GIS_SRC).then(() => new Promise((resolve, reject) => {
    if (!_tokenClient) {
      _tokenClient = google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: DRIVE_SCOPE, callback: () => {}, error_callback: () => {} });
    }
    // GIS delivers POPUP-LEVEL failures to `error_callback`, NOT to `callback`: the popup being blocked/closed, the
    // page's JS origin not being authorised for the OAuth client, or a COOP/FedCM hand-off failure. WITHOUT this
    // handler those were swallowed and sign-in hung SILENTLY - "Google authenticates (passkey), then drops back to
    // the app still signed out" - because the token Promise never settled. Surface the reason (toast + console).
    _tokenClient.error_callback = (err) => {
      console.warn('Diagramforce: Google sign-in error_callback', err);   // full detail (type/message) for diagnosis
      const type = (err && err.type) || '';
      if (type === 'popup_closed') { reject(new Error('Google sign-in cancelled.')); return; }   // quiet (caller matches /cancel/)
      if (type === 'popup_failed_to_open') { reject(new Error('The sign-in window was blocked - allow it for this site and try again.')); return; }
      reject(new Error(`Google sign-in failed: ${(err && (err.message || err.type)) || 'unknown error'}. The site's OAuth origin or a security header may need fixing.`));
    };
    // The callback is reassigned each call so it resolves THIS request's promise.
    _tokenClient.callback = (resp) => {
      if (resp.error) { reject(new Error(resp.error_description || resp.error)); return; }
      _accessToken = resp.access_token;
      _tokenExpiry = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
      checkAccount(_accessToken);   // before any heal or reconcile trusts a 404 (they ask accountReady)
      // Connecting defaults auto-sync ON ("auto-save whenever connected"). Only when the key is UNSET (the very
      // first connect) - a later explicit toggle to '0' (manual mode) is respected, never re-enabled on re-auth.
      if (localStorage.getItem(LS.autosync) == null) localStorage.setItem(LS.autosync, '1');
      // A fresh token means we're connected again — clear every tab's needs-signin flag and refresh the navbar
      // NOW, instead of leaving the red "Sign in" icon up until the next cadence tick (the reported ~30 s lag
      // after re-authing via the Save Manager / a share flow).
      driveByTab.forEach((st) => { if (st && st.needsSignin) st.needsSignin = false; });
      notify();
      armSilentRefresh();   // Slot only (no-op elsewhere): a fresh token 60 s before this one lapses, no click
      // Wire the page-hide flush NOW that we're connected - NOT only on the auto-sync path. Work-boundary saves
      // (switch/open/close already fire auto-independently; this adds leave-the-page) must run in manual mode too,
      // so closing the window flushes the active tab's edits even with Auto-sync Diagrams unchecked. Idempotent.
      wireHiddenFlush();
      wireOnlineRetry();
      // Start the recurring upstream poll now we're connected - so shared-file changes surface even while idle, not
      // only after the next local edit/save (idempotent; cleared on disconnect).
      startUpstreamPoll();
      // Catch-up save: flush whatever accumulated while the token was lapsed. Universal (every re-auth path), and
      // coalesced with the explicit signIn()/enableAutosync() sweeps so it never double-runs.
      scheduleCatchUpSave();
      resolve(_accessToken);
    };
    // `login_hint` is the documented name; GIS also reads the older `hint`, which this used until 1.26.6.
    let storedAccount = null;
    try { storedAccount = localStorage.getItem(LS.account); } catch { /* private mode */ }
    const loginHint = tokenLoginHint({ inSlot: isInSlot(), openWithHint: _loginHint, storedAccount });
    _tokenClient.requestAccessToken({ prompt, ...(loginHint ? { login_hint: loginHint } : {}) });
  }));
}

// Separate token client for the `email` scope — its own consent, requested only on demand (org
// sharing). Returns an access token that can read userinfo. We never store it; the derived email is
// cached instead, so this prompts at most once per session.
// ── Inside Slot: no popup blocker, so the token keeps itself alive ─────────────────────────────────────────
// Everything below is gated on `isInSlot()` (js/persistence/host-env.js) and is a no-op in a browser. The reason
// browsers need the hourly click is that GIS's popup is blocked outside a user gesture; Slot lets script open a
// window, the account's session is already in its store and Google remembers the grant, so `prompt: 'none'`
// completes and closes on its own. Slot holds that popup back from the screen so nothing flashes. If 'none' is
// refused (grant revoked, session gone) the token simply lapses and the red icon asks for a click, as today.
let _refreshTimer = null;
let _silentRefresh = null;   // the silent refresh in flight, or null
function armSilentRefresh() {
  if (_refreshTimer) { clearTimeout(_refreshTimer); _refreshTimer = null; }
  if (!isInSlot()) return;
  _refreshTimer = setTimeout(() => { _refreshTimer = null; void refreshSilently(); }, silentRefreshDelay(_tokenExpiry));
}
function refreshSilently() {
  if (!isInSlot() || !isDriveConfigured() || isSessionHalted()) return Promise.resolve();   // a superseded window needs no token (A14)
  if (_silentRefresh) return _silentRefresh;
  if (_refreshTimer) { clearTimeout(_refreshTimer); _refreshTimer = null; }
  _silentRefresh = getToken({ prompt: 'none', force: true })
    .then(() => {}, (e) => { console.info('Diagramforce: silent Drive token refresh declined (will ask on the next click)', e && e.message); })
    .finally(() => { _silentRefresh = null; notify(); });
  notify();   // after the assignment, so a lapsed token reads "Reconnecting" from the first frame
  return _silentRefresh;
}
/** Slot, 2026-11-01: the Mac's sleep delays the refresh due 60 s before expiry (page timers do not fire while it sleeps
 *  or sits in low-power wake), and on wake the token arrives 3-5 s after the refresh starts. Until then the token has
 *  lapsed, and the clock alone read that as signed out: the Drive icon and the sync state went red for 2-5 s. A lapsed
 *  token with a silent refresh pending (the overdue timer) or running is "reconnecting"; red waits for the refresh to
 *  be declined. Slot only: a browser has no silent refresh, so its lapse is a real "sign in". */
function silentlyReconnecting() {
  return isInSlot() && !!_accessToken && !tokenValid() && !!(_silentRefresh || _refreshTimer);
}
/** A background Drive call that finds the token lapsed mid-reconnect waits for that refresh instead of failing (a
 *  failed autosave marks the tab "sign in" until its next save). Starts the overdue refresh now. Resolves to the fresh
 *  token, or null when the refresh was declined. */
async function tokenAfterReconnect() {
  if (!silentlyReconnecting()) return null;
  await refreshSilently();
  return tokenValid() ? _accessToken : null;
}
/** Google's Picker cannot sign in inside Slot. The Picker is an iframe on docs.google.com inside diagramforce.com, and in
 *  an app's WKWebView that frame reports storage access before any grant and is sent no cookies - while Safari, same
 *  WebKit, sends it the whole session. Measured 2026-09-21 with Safari's inspector on Slot's tab; WebKit's defect in the
 *  embedded case, reported to Apple, and nothing on either side reaches it (Slot's limits/webkit-storage-access.md has
 *  the chain and everything tried). The two Picker doors say so up front instead of showing Google's dead end. Only in
 *  Slot; a browser runs the Picker as it always has, and everything on the Drive API works in Slot as before. */
function pickerUnavailableInSlot() {
  // Each door now says this up front and is disabled in Slot (Load, Share, the Save Manager), so this is the safety
  // net for any path that still reaches the Picker. Two sentences and no timer (Slot's review, 2026-10-15): the 10 s
  // paragraph it replaced told the user to use Load right after closing Load.
  showToast(`${SLOT_PICKER_NOTE} ${SLOT_OPEN_IN_BROWSER}`, 'info', { sticky: true });
}

/** Boot inside Slot: restore the Drive connection without a click when the user connected here before. Awaited by
 *  `loadDriveRef` so a Drive "Open with" launch reads the file with this token instead of showing the sign-in
 *  modal - the connect is already in flight, the file open just waits for it. Fire-and-forget from app.js. */
let _autoConnect = null;
export function autoConnectInSlot() {
  if (_autoConnect) return _autoConnect;
  if (!shouldAutoConnect({ inSlot: isInSlot(), configured: isDriveConfigured(), autosyncKey: localStorage.getItem(LS.autosync) })) return null;
  _autoConnect = signIn({ silent: true }).catch(() => {}).finally(() => { _autoConnect = null; });
  return _autoConnect;
}

let _emailTokenClient = null;
function getEmailToken() {
  const { clientId } = googleConfig();
  if (!clientId) return Promise.reject(new Error('Google Drive is not configured for this origin.'));
  return loadScript(GIS_SRC).then(() => new Promise((resolve, reject) => {
    if (!_emailTokenClient) {
      _emailTokenClient = google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: EMAIL_SCOPE, callback: () => {} });
    }
    _emailTokenClient.callback = (resp) => {
      if (resp.error) { reject(new Error(resp.error_description || resp.error)); return; }
      resolve(resp.access_token);
    };
    _emailTokenClient.requestAccessToken({ prompt: '' });
  }));
}

// ── small fetch helpers ──
async function readErr(res) {
  try { return `${res.status} ${(await res.json())?.error?.message || res.statusText}`; }
  catch { return `${res.status} ${res.statusText}`; }
}
/** A typed Error for a failed Drive response: `.status` plus Drive's `errors[0].reason`. The reason is what tells a
 *  403 "no access" (the link is dead) from a 403 rate limit or full Drive (retry later) - healDecision reads it. */
async function driveError(res) {
  let message = `${res.status} ${res.statusText}`, reason = null;
  try {
    const body = await res.json();
    const err = body && body.error;
    if (err) {
      message = `${res.status} ${err.message || res.statusText}`;
      reason = (Array.isArray(err.errors) && err.errors[0] && err.errors[0].reason) || err.status || null;
    }
  } catch { /* non-JSON body: status only */ }
  const e = new Error(message);
  e.status = res.status; e.reason = reason;
  return e;
}
function multipartBody(metadata, jsonStr, boundary) {
  return (
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${jsonStr}\r\n--${boundary}--`
  );
}

// ── Per-tab Drive sync state ─────────────────────────────────────────────────
// Keyed by tab id, so re-saving a tab UPDATES its file (stable id ⇒ short link stays
// valid) and each tab syncs independently. The persistable bits (fileId, sync,
// lastSavedAt) are mirrored into tab meta via pctx.persistTabDrive so a sync survives
// a reload (re-seeded by hydrateTabDrive on session restore).
const driveByTab = new Map();   // tabId -> per-tab Drive state (see tabState below)
const activeTabId = () => (pctx.activeTabIdCb ? pctx.activeTabIdCb() : '__single__');
// Bumped by disconnectDrive. A save, sweep or poll that was waiting on Drive when the user disconnected must not write
// its answer into the tabs Disconnect just cleared: a save re-linked its tab, and a poll or a token-less sweep put back
// a red "Sign in" or an amber Refresh (review 2026-10-15, A6). Each compares the value it started with.
let _driveEpoch = 0;
const disconnectedSince = (epoch) => epoch !== _driveEpoch;
function tabState(id) {
  let s = driveByTab.get(id);
  if (!s) {
    s = {
      fileId: null,            // the MASTER file id (My Drive) — or the source id of a diagram opened from a link
      headRevisionId: null,    // master's Drive head revision at our last write/read → cross-device divergence baseline
      modifiedTime: null,      // master's modifiedTime at last sync (display / tie-break)
      conflict: false,         // a write was paused because the remote moved under us (autosave can't pop a modal)
      copies: [],              // fan-out targets {fileId, driveId, folderId, label, lastRevisionId, lastPushedAt, conflict}
      // The UPSTREAM file this diagram was opened from via a #gd= share link (Shared File model). The user keeps
      // their own My Drive master in `fileId`; `sharedSource` is a fan-out target written back to ONLY when the
      // user has writer permission. {fileId, canEdit (null=unknown), lastRevisionId, lastPushedAt, conflict}.
      sharedSource: null,
      // Phase B: when set, `fileId` IS a file shared TO the user that they edit DIRECTLY (a Collab/received-editable
      // share, or a team Shared-Drive file) - the ONE source of truth, no working copy, no write-back. {sharedBy}.
      // A private My-Drive backup mirror (a kind:'mydrive-backup' copy) is minted on the first save.
      sharedInEdit: null,
      outgoingGrants: 0,   // # of direct view/edit invites you granted on this master (live-reconciled via listActiveShareGrants)
      folderId: null, driveId: null, folderName: null,   // a picked Shared-Drive folder → a COPY target (NOT the master's home)
      // The file's own name when the tab shows another one ("Plan 2" beside an open "Plan"). Saves carry it, so a name
      // the app gave the tab stays local to it; the user's rename clears it (keepDriveName, review RA2).
      driveName: null,
      lastSavedAt: 0, lastHash: null, dirty: false, saving: false, needsSignin: false,
    };
    driveByTab.set(id, s);
  }
  return s;
}

// ── Settings (localStorage; provider-scoped so other providers can reuse the seam) ──
const LS = { autosync: 'df.gdrive.autosync', folder: 'df.gdrive.folderId', account: 'df.gdrive.account' };

// ── Which Google account the Drive links belong to ─────────────────────────────────────────────────────────────
// Under drive.file a DIFFERENT account cannot see the first account's files: every probe 404s. The dead-link heal then
// cleared every link and re-created every master in the other account's Drive (audit 2026-09-23). So remember the
// account the links were made with (Drive `about.user.permissionId`, readable under drive.file), and while a different
// one is signed in, fail closed: no link is cleared and nothing is re-created. Disconnect (the explicit "I am done with
// this account") forgets it, so the next account is adopted cleanly.
// Every step that reads a 404 as "gone" (clear a link, re-create a master, prune a copy, promote a backup, mark an
// original lost) asks `accountReady()` first and acts only on a POSITIVE match. An unknown account (the `about` call
// failed or was dropped) is not a match: it used to be, and reconcile then re-created masters in the wrong Drive
// (drive review 2026-10-05, A4 + A5).
let _accountMismatch = null;   // { was, now } while signed in as an account the links do not belong to
let _accountVerified = false;  // the signed-in account is known to be the one the links were made with
let _accountCheck = Promise.resolve();
let _accountCheckedAt = 0;
const ACCOUNT_RETRY_MS = 60000;   // an unverified account is re-checked at most once a minute
const accountTrusted = () => _accountVerified && !_accountMismatch;
function warnAccountMismatch(was, now) {
  const first = !_accountMismatch;
  _accountMismatch = { was, now };
  if (first) showError(`You are signed in to Google Drive as ${now}, but these diagrams are synced to ${was}. Nothing will be moved or re-created: sign in as ${was} to keep syncing, or Disconnect Drive first to start over with this account.`);
}
/** No account stored yet (first sign-in after an upgrade, or a cleared key) while tabs already link own masters:
 *  adopt this account only if it can see one of them. All of them answering 404 / no-access means another account;
 *  a 5xx or a rate limit proves nothing either way (null: stay unverified, retry later). Masters saved in the last
 *  minute are skipped: a just-created file can lag files.get. */
async function linkedMastersVisible(token) {
  const now = Date.now();
  const masters = [...driveByTab.values()].filter((s) => s && s.fileId && !s.imported && !s.sharedSource && !s.sharedInEdit
    && now - (s.lastSavedAt || 0) > RECONCILE_FRESH_MS).slice(0, 5);
  if (!masters.length) return true;
  let unknown = false;
  for (const s of masters) {
    try { await remoteMeta(s.fileId, token); return true; }
    catch (e) { if (healDecision(e && e.status, { imported: false, reason: e && e.reason }) !== 'recreate') unknown = true; }
  }
  return unknown ? null : false;
}
function checkAccount(token) {
  _accountVerified = false;   // a new token can be a different account until `about` says otherwise
  _accountCheckedAt = Date.now();
  _accountCheck = (async () => {
    try {
      // displayName (1.29.0): the author name a new comment carries. Same call, same scope - no extra request.
      const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress,displayName)', { headers: { Authorization: 'Bearer ' + token } });
      if (!res.ok) { noteError('drive:account-check', new Error(`about ${res.status}`)); return; }
      const user = (await res.json())?.user;
      if (!user || !user.permissionId) return;
      if (user.permissionId !== _emailAccount) { _emailAccount = user.permissionId; forgetUserEmail(); }
      // The Drive account's own address names its Organisation. The `email`-scope token is a separate grant, which
      // Google can give for another signed-in account after a switch (review round 2, S1-6 follow-up).
      if (user.emailAddress) _userEmail = user.emailAddress;
      _userName = typeof user.displayName === 'string' ? user.displayName.trim() : '';
      let stored = null;
      try { stored = JSON.parse(localStorage.getItem(LS.account) || 'null'); } catch { stored = null; }
      if (!stored || !stored.permissionId) {
        const visible = await linkedMastersVisible(token);
        if (visible === null) return;
        if (!visible) { warnAccountMismatch('the Google account you used for them', user.emailAddress || 'this account'); return; }
        try { localStorage.setItem(LS.account, JSON.stringify({ permissionId: user.permissionId, email: user.emailAddress || '' })); } catch { /* private mode */ }
        _accountMismatch = null; _accountVerified = true;
      } else if (stored.permissionId !== user.permissionId) {
        warnAccountMismatch(stored.email || 'another account', user.emailAddress || 'this account');
      } else {
        _accountMismatch = null; _accountVerified = true;
      }
    } catch (e) { noteError('drive:account-check', e); /* unknown account: nothing destructive runs until it is known */ }
  })();
  return _accountCheck;
}
/** Resolve the account check (re-running it when it is still unknown) and say whether a 404 may be trusted. */
async function accountReady() {
  if (!_accountVerified && !_accountMismatch && tokenValid() && Date.now() - _accountCheckedAt > ACCOUNT_RETRY_MS) checkAccount(_accessToken);
  await _accountCheck;
  return accountTrusted();
}
const CADENCE_DEFAULT = 120000;   // 2 min — conservative to keep Drive revisions sparse (drives the upstream poll interval)
export function isAutosyncOn() { return localStorage.getItem(LS.autosync) === '1'; }
export function isSignedIn() { return tokenValid(); }
/** "Connected" once signed in, auto-sync is on, or a tab the USER saved has a Drive file — gates the menu
 *  shape. An IMPORTED tab (opened from a `#gd=` share link, possibly anonymously / logged out) must NOT
 *  count: a view-only recipient should get the recipient menu (Connect + Refresh), not the full owner menu
 *  with Version history (item 10). isSignedIn covers the case where the user opened their OWN file. */
export function isDriveConnected() {
  if (isSignedIn() || isAutosyncOn()) return true;
  for (const s of driveByTab.values()) if (s.fileId && !s.imported) return true;
  return false;
}

// ── "Diagramforce" Drive folder (created once; all synced files live there) ──────
let _folderPromise = null;
/** Drop the cached folder id - a CREATE into it just failed with 404, so the folder was deleted or trashed in Drive.
 *  The id used to be cached forever, so every later create targeted the dead parent (audit 2026-09-23). */
function forgetFolder() {
  try { localStorage.removeItem(LS.folder); } catch { /* private mode */ }
  _folderPromise = null;
}

async function ensureFolder(token) {
  const cached = localStorage.getItem(LS.folder);
  if (cached) return cached;
  if (_folderPromise) return _folderPromise;
  _folderPromise = (async () => {
    try {
      // App-created folders are visible under drive.file — reuse one if localStorage was cleared. OWNED only: a folder
      // named "Diagramforce" that someone shared with the user (and they opened once) must never receive their files.
      const q = encodeURIComponent("mimeType='application/vnd.google-apps.folder' and name='Diagramforce' and trashed=false and 'me' in owners");
      const f = await fetch(`${API}?q=${q}&fields=files(id)&spaces=drive&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
      // A FAILED lookup says nothing about whether the folder exists: creating one here made a second "Diagramforce"
      // folder that every later file went to (drive review C5). This file lands in My Drive root instead (the folder
      // is only tidiness: listings match by name and type), and the next call looks again.
      if (!f.ok) { noteError('drive:folder-lookup', new Error(`folder lookup ${f.status}`)); return null; }
      { const j = await f.json(); if (j.files?.[0]?.id) { localStorage.setItem(LS.folder, j.files[0].id); return j.files[0].id; } }
      const c = await fetch(API + '?fields=id&supportsAllDrives=true', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Diagramforce', mimeType: 'application/vnd.google-apps.folder' }),
      });
      if (!c.ok) return null;   // non-fatal: the file just lands in My Drive root instead
      const j = await c.json(); localStorage.setItem(LS.folder, j.id); return j.id;
    } catch { return null; }
  })();
  // Don't pin a FAILED lookup for the rest of the session - a later save may succeed where this one could not.
  const p = _folderPromise;
  p.then((id) => { if (!id && _folderPromise === p) _folderPromise = null; });
  return p;
}

let _statusListener = null;
// Count of tabs mid-write RIGHT NOW (any tab, not just the active one). doSave bumps it around its writeFile
// so getDriveStatus can animate the navbar for background-tab saves during a sign-in / cadence sweep (item #1).
let _savingCount = 0;
/** The navbar registers here; called on every Drive-state change for the active tab. */
export function setDriveStatusListener(cb) { _statusListener = cb; }
function notify() { try { _statusListener?.(); } catch { /* ignore */ } }

/**
 * Drive sync status for the ACTIVE tab — drives the navbar icon's colour + glyph + text.
 * state: off | synced | pending | saving | failed | refresh | conflict | error | reconnecting | held.  showText: only when auto-sync is on
 * (per design — the icon alone otherwise), and always for a state the user should act on or know about.
 */
/** A Drive write a page release would cut short: one on the wire that started under two minutes ago. Not an unpushed
 *  edit: the browser session keeps it and the next open pushes it, and since 2026-10-16 Slot keeps a tab that answers
 *  yes with no time limit, so a dirty flag no write will clear (a shared master in Drive's trash answers "blocked"
 *  with no error flag, every time) would have held the tab for good. The two minutes bound a request that hangs. */
const PUSH_HOLD_MS = 120000;
let _saveStartedAt = 0;
export function drivePushPending() {
  return _savingCount > 0 && Date.now() - _saveStartedAt < PUSH_HOLD_MS;
}

export function getDriveStatus() {
  const auto = isAutosyncOn();
  const s = driveByTab.get(activeTabId());
  // Auto-syncing but the ~1 h token has lapsed → show red "sign in" NOW (don't keep
  // showing blue "synced" when the next save would actually fail). Manual mode is handled at the 'synced' branch
  // below (a conflict/refresh must still surface in manual mode, so this early return stays autosync-only).
  if (auto && !tokenValid()) return { state: silentlyReconnecting() ? 'reconnecting' : 'error', showText: true, lastSavedAt: s?.lastSavedAt || 0 };
  // A tab whose graph lost parts of a newer release's file writes nothing to Drive (B2 follow-up): it reads "Paused",
  // and the menu says why and what brings the whole diagram back. Shown once Drive is in play for it (its own file, or
  // a connected account: an anonymous viewer of a link saves nothing anyway), before any other state: a save that
  // cannot run is not "Synced", "pending" or "Review".
  if (s && s.holdVersion && (s.fileId || isDriveConnected())) {
    const h = holdFacts(s);
    return { state: 'held', held: true, heldText: heldSyncText(h), stale: h.stale, refreshable: h.refreshable, showText: true, lastSavedAt: s.lastSavedAt || 0 };
  }
  // A look-only older version never syncs: it read "Synced", or "pending" after an edit (drive review C9). The navbar
  // says what it is and offers the explicit save that makes it a normal diagram.
  if (s && s.localOnly) return { state: 'off', lookOnly: true, showText: false, lastSavedAt: 0 };
  let state = 'off';
  if (s && s.needsSignin) state = 'error';
  else if (s && (s.conflict || (s.copies || []).some((c) => c && c.conflict))) state = 'conflict';   // paused — needs Pull/Keep/Fork
  else if (s && ((s.sharedSource && s.sharedSource.upstreamChanged) || s.upstreamChanged)) state = 'refresh';   // the shared file changed upstream — pull available (item 6 + B2 direct-edit)
  else if (s && s.saving) state = 'saving';
  // A save Drive did not take (offline, 5xx, a full Drive, an unverifiable conflict check): "pending" promised the edits
  // would sync while every save failed, and said nothing of why (review 2026-10-15, A2). Cleared by the next save.
  else if (s && s.lastError) state = 'failed';
  else if (s && s.dirty) state = 'pending';
  // A Drive-LINKED tab with NO live token reads "sign in to reconnect", NOT a misleading "Synced": the token is
  // per-tab in memory, so a FRESH tab (a Drive "Open with" launch, or any new tab in the same browser) is signed
  // OUT even when another tab is signed in, and Load + Version history already gate on the real token. Only this
  // otherwise-CLEAN synced claim is corrected — conflict/refresh/saving/pending above are more actionable and
  // still surface as themselves (the E2E covers them) (CR: fresh-tab false "Synced").
  else if (s && s.fileId) state = tokenValid() ? 'synced' : silentlyReconnecting() ? 'reconnecting' : 'error';
  else if (auto) state = 'synced';        // auto on, nothing pending/saved yet → idle/ok (token guaranteed: the early return above caught auto + no token)
  // ANY tab saving (incl. a background tab during a multi-tab sweep) animates the navbar - the active-tab
  // check above only covers the active tab, so a sign-in/cadence sweep of OTHER tabs would never spin. The
  // global counter surfaces it as one continuous spin. Never mask the higher-priority error/conflict states.
  if (_savingCount > 0 && state !== 'error' && state !== 'conflict' && state !== 'refresh' && state !== 'failed') state = 'saving';
  // Conflict + Refresh show their text even in manual mode — the user must act, an icon alone is too quiet.
  const failText = state === 'failed' ? saveFailureText({ ...s.lastError, offline: typeof navigator !== 'undefined' && navigator.onLine === false, auto }) : null;
  // Refresh on your OWN diagram (saved elsewhere, A5) is not "the original shared file": the copy says which.
  const refreshOwn = state === 'refresh' && !!(s && s.upstreamChanged && !s.sharedInEdit);
  return { state, showText: auto || state === 'error' || state === 'conflict' || state === 'refresh' || state === 'failed', lastSavedAt: s?.lastSavedAt || 0, failText, refreshOwn };
}

function persistState(id, s) {
  pctx.persistTabDrive?.(id, {
    driveFileId: s.fileId, driveSync: true, driveLastSavedAt: s.lastSavedAt, driveImported: !!s.imported,
    driveFolderId: s.folderId || null, driveDriveId: s.driveId || null,
    driveHeadRevisionId: s.headRevisionId || null,
    // Persist the content-dedupe hash so a no-change manual save after a RELOAD still dedupes (else the first
    // post-reload save always spawned a spurious revision — reported version-history bug).
    driveLastHash: s.lastHash || null,
    driveCopies: s.copies && s.copies.length ? s.copies : null,
    driveSharedSource: s.sharedSource || null,   // the upstream shared file (Shared File fan-out model)
    driveSharedInEdit: s.sharedInEdit || null,   // Phase B: fileId IS a shared file edited directly (no working copy)
    driveOutgoingGrants: s.outgoingGrants || 0,  // # of direct view/edit invites on the master → tab "shared out" glyph
    driveLocalOnly: !!s.localOnly,               // a look-only copy (an older version) - automatic saves skip it
    driveViewEdited: !!s.viewEdited,             // a master-less view share the user edited (doSaveInner's Mode C guard)
    drivePendingRename: !!s.pendingRename,       // renamed while signed out: the next sweep renames the Drive file (A13)
    driveName: s.driveName || null,              // the file's own name, kept while the tab shows another (RA2)
    driveHoldVersion: s.holdVersion || null,     // its graph lost parts of a newer release's file: nothing writes it to Drive
  });
}

/** Re-seed runtime sync state from persisted tab meta (session restore). */
export function hydrateTabDrive(id, meta) {
  if (!meta || (!meta.driveFileId && !meta.driveSharedSource && !meta.driveLocalOnly && !meta.driveHoldVersion)) return;   // a shared tab may have NO own master yet
  const s = tabState(id);
  s.localOnly = !!meta.driveLocalOnly;
  // Kept across a reload on purpose: the advised reload brings the build that knows the parts, but the tab still holds
  // the thinned graph until Refresh fills it again, and the next autosave would write that graph (B2 follow-up).
  s.holdVersion = typeof meta.driveHoldVersion === 'string' && meta.driveHoldVersion ? meta.driveHoldVersion : null;
  s.viewEdited = !!meta.driveViewEdited;
  s.pendingRename = !!meta.drivePendingRename;
  s.driveName = meta.driveName || null;
  s.fileId = meta.driveFileId || null;
  // The upstream shared file (Shared File model). A tab opened from a #gd= link can carry a sharedSource with
  // no own master yet (fileId null) until its first save.
  s.sharedSource = meta.driveSharedSource || null;
  s.sharedInEdit = meta.driveSharedInEdit || null;   // Phase B: fileId is a directly-edited shared file (no working copy to mint)
  s.outgoingGrants = meta.driveOutgoingGrants || 0;   // survives reload so the "shared out" glyph stays until the next live reconcile
  s.lastSavedAt = meta.driveLastSavedAt || 0;
  // Survives reload so "Refresh imported diagram" stays available on a Drive-opened tab.
  s.imported = !!meta.driveImported;
  // Cross-device divergence baseline + fan-out copy targets (Phase 2) survive a reload too, so the
  // lost-update guard + "push but never clobber" keep working after a session restore.
  s.headRevisionId = meta.driveHeadRevisionId || null;
  s.lastHash = meta.driveLastHash || null;   // restore the dedupe baseline so a no-change save post-reload skips
  s.copies = Array.isArray(meta.driveCopies) ? meta.driveCopies : [];
  // A picked Shared-Drive folder is now a COPY target (not the master's home); folderId + driveId
  // are enough to re-create that copy on the next save. The folder NAME is runtime-only display.
  s.folderId = meta.driveFolderId || null;
  s.driveId = meta.driveDriveId || null;
  // An EDITABLE (Collab) shared-in tab RESTORED from the session may carry a sharedSource but never had its own
  // My-Drive working copy minted; link/create it now so the My-Drive chip lights + the Load list de-dups. Self-gates
  // on a live token, so at restore-time it's usually a no-op; the sign-in sweep then mints it. Best-effort.
  // Mode C: a VIEW (Copy) share (canEdit !== true) deliberately stays master-less - it forks to a "(changed)" copy
  // only on the first edit - so it is NOT minted here (that eager mint was the orphan/duplicate-row source).
  if (s.sharedSource && s.sharedSource.fileId && !s.fileId && s.sharedSource.canEdit === true) ensureSharedWorkingCopy(id).catch(() => {});
}

/** Item 1.3: re-link a freshly LOADED browser archive to its Drive master + restore the shares it fanned out
 *  to. hydrateTabDrive only seeds runtime state (it assumes the tab object already carries the meta, true on
 *  session restore); a just-imported tab does NOT, so we also persistState to MIRROR it onto the tab object
 *  (the "In My Drive" chip + Shared-copies list + session). The next connect's reconcile verifies the fileId,
 *  so a since-deleted master self-heals (clears the link + re-saves) rather than pointing at a ghost. */
export function adoptDriveMetaIntoTab(id, meta) {
  // A look-only copy has no file of its own but must keep its flag (see archiveTabToBrowser in tabs.js).
  if (!meta || (!meta.driveFileId && !meta.driveSharedSource && !meta.driveLocalOnly && !meta.driveHoldVersion)) return;
  hydrateTabDrive(id, meta);
  // Reopened beside a same-named tab, an archive's tab is "Plan 2": its saves keep the name its file holds, the
  // archived tab's own name when it had no other (RA2).
  keepDriveName(id, tabState(id), meta.driveName || meta.tabName);
  persistState(id, tabState(id));
  notify();   // the navbar rendered the new tab before its linkage arrived: a held one read "off" (B2 follow-up)
}

/** Build the share-style payload (active tab) the load pipeline already understands. */
/** The ACTIVE tab's live graph, COMPACTED like every other save path (session + JSON export). The Drive
 *  save used to send the full `graph.toJSON()` — much larger files, and a serialization volatile enough
 *  that "unchanged" re-saves still differed → a spurious Drive revision each time. Compacting matches the
 *  stored `.dgf` + makes the dedupe hash stable. (Non-active tabs read `getTabGraph`, already compacted.) */
function liveGraphForSave() {
  const g = pctx.graph.toJSON();
  return pctx.compactGraphForSave ? pctx.compactGraphForSave(g) : g;
}

// #7: {name,icon,color} of a tab's group, or null. Stamped into the .dgf so opening one diagram from Drive
// recreate-or-rejoins its tab group. NOT part of the dedupe hash (g/n/t/m only), so it never spawns a revision.
function groupMetaForTab(tab) {
  const gid = tab && tab.groupId;
  if (!gid || !pctx.getGroups) return null;
  const g = (pctx.getGroups() || []).find((x) => x && x.id === gid);
  return g ? { name: g.name, icon: g.icon || null, color: g.color || null } : null;
}

/** The name a Drive save of tab `id` carries: its file's own name while the tab shows another one, else the tab's. */
function saveName(id, tabName) {
  return (id != null && driveByTab.get(id)?.driveName) || tabName || 'Diagram';
}

/** Record Drive's own name (`name`, the body of the file the tab now holds) when the tab shows another one: "Plan 2"
 *  beside an open "Plan", or "Plan (Drive)". The first real edit used to write the tab's name into the file, so a name
 *  the app gave the tab renamed the file's diagram (review RA2, owner decision 2026-10-15). Call it before loadedHash,
 *  whose baseline is the tab as it would save. Only the user's rename clears it (renameDriveMaster). */
function keepDriveName(id, s, name) {
  const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
  s.driveName = tab && name && String(name) !== tab.name ? String(name) : null;
}

function currentDiagramData() {
  const aid = pctx.activeTabIdCb ? pctx.activeTabIdCb() : null;
  const activeTab = aid && pctx.getAllTabs ? (pctx.getAllTabs() || []).find((t) => t && t.id === aid) : null;
  const group = groupMetaForTab(activeTab);
  return {
    v: 1,
    av: pctx.appVersion,
    name: saveName(aid, pctx.tabNameCb ? pctx.tabNameCb() : 'Diagram'),
    type: pctx.diagramTypeCb ? pctx.diagramTypeCb() : 'architecture',
    mappingMode: pctx.mappingModeCb ? pctx.mappingModeCb() : false,
    graph: liveGraphForSave(),
    viewport: pctx.getTabViewport && pctx.activeTabIdCb ? pctx.getTabViewport(pctx.activeTabIdCb()) : null,
    ...(group ? { group } : {}),
  };
}

/** Same payload for ANY tab — active tab from the live graph, others from stored JSON. */
function dataForTab(tab) {
  const isActive = tab.id === activeTabId();
  // COMPACT the graph for BOTH active and non-active tabs. The active path already compacts (liveGraphForSave);
  // a non-active tab must compact its stored graph the SAME way, else its content-hash (raw) never matches the
  // baseline written while it was active (compacted) — which made every autosync re-save an unchanged non-active
  // tab and spawn a no-change Drive revision. Compacting both keeps the dedupe hash basis consistent.
  const stored = pctx.getTabGraph ? pctx.getTabGraph(tab.id) : null;
  const graph = isActive
    ? liveGraphForSave()
    : (stored && pctx.compactGraphForSave ? pctx.compactGraphForSave(stored) : stored);
  const group = groupMetaForTab(tab);   // #7
  return {
    v: 1,
    av: pctx.appVersion,
    name: saveName(tab.id, tab.name),
    type: pctx.normalizeDiagramType(tab.diagramType || 'architecture'),
    mappingMode: pctx.getTabMappingMode ? pctx.getTabMappingMode(tab.id) : false,
    graph,
    viewport: pctx.getTabViewport ? pctx.getTabViewport(tab.id) : null,
    ...(group ? { group } : {}),
  };
}

// One-time-per-session guard so the (network) reconcile runs at most once, lazily, on the first sweep.
let _driveReconcileDone = false;
// A just-created file can lag a few seconds before files.get/list see it; don't probe-and-clear a recently-saved
// master (that could clear a link the create just made and spawn a duplicate). Only reconcile links older than this.
const RECONCILE_FRESH_MS = 60000;
/** Reconcile the per-tab Drive links once per session:
 *   1. LEGACY `imported:true` tabs (pre Shared File model) — need the owner's `listMyDiagrams` LIST to tell an
 *      own mis-flagged file from a real third-party share (ownership isn't on a single-file GET under
 *      `drive.file`): fileId IS owned → un-flag (sync in place); NOT owned → convert to the Shared File model
 *      (old fileId becomes the upstream `sharedSource`). The list is fetched ONLY when such tabs exist.
 *   2. OWN masters — clear the link on DIRECT per-file evidence via a `remoteMeta` probe, NEVER on list
 *      non-membership: a 404/403 (`healDecision 'recreate'`), a `trashed:true`, OR the file is not a recognizable
 *      Diagramforce master (`isRecognizedDgfMaster`: lacks the `.dgf` MIME/name AND `appProperties.dfType` — e.g.
 *      a stale pointer at a legacy `.diagramforce.json` from a pre-`.dgf` dev build, which `listMyDiagrams` can't
 *      see, so the diagram stays forever "already up to date" against a file that never appears in the library).
 *      A live `.dgf` master is KEPT even when `listMyDiagrams` lagged / renamed / MIME-downgraded / paginated past
 *      it — so we never orphan it into a duplicate (or fork a Picker-opened shared file). A cleared link
 *      (fileId/lastHash/headRevisionId/modifiedTime → null) makes the next sweep RECREATE a fresh `.dgf` (the
 *      content-hash dedupe would otherwise skip the write forever). A freshness guard skips masters saved < 60 s ago.
 *  Non-fatal: a list/probe failure leaves everything as-is for a later retry. */
async function reconcileDriveLinks() {
  const epoch = _driveEpoch;   // a Disconnect while this waits on Drive leaves the cleared tabs alone (A6)
  // Open tabs only: driveByTab keeps the state of CLOSED tabs too, and probing their files was pure cost.
  const openIds = new Set((pctx.getAllTabs ? pctx.getAllTabs() : []).map((t) => t && t.id));
  const entries = [...driveByTab.entries()].filter(([id]) => openIds.has(id));
  // SELF-COPY heal (no network needed): a tab whose `fileId` is ALSO listed in its own `copies[]` is in a
  // self-contradictory state — it believes its master and one of its fan-out targets are the same file. The only way
  // that state arises is a `reconcileTabDriveLinks` adopt that name-matched the tab's own Shared-Drive copy (identical
  // name, identical bytes) after the real master was deleted in Drive. Left alone, the tab writes only to the Shared
  // Drive (nothing lands in My Drive again) and `fanOutToCopies` flags a permanent false `conflict` against itself.
  // Drop the bogus master link — a fresh My-Drive master is created on the next save — and KEEP the copy entry, which
  // is a genuine fan-out target. The `reserved` filter in reconcileTabDriveLinks stops it recurring.
  for (const [id, s] of entries) {
    if (!s.fileId || !(s.copies || []).some((c) => c && c.fileId === s.fileId)) continue;
    s.fileId = null; s.lastHash = null; s.headRevisionId = null; s.modifiedTime = null; s.driveId = null;
    persistState(id, s);
  }
  const legacy = entries.filter(([, s]) => s.imported && s.fileId);
  // Own masters only: a direct-edit SHARED file (sharedInEdit, Mode B) is a colleague's file, never cleared + re-created
  // as a private one here (audit 2026-09-23, P0-7).
  const ownMasters = entries.filter(([, s]) => s.fileId && !s.imported && !s.sharedSource && !s.sharedInEdit);
  const withCopies = entries.filter(([, s]) => s.copies && s.copies.length);
  if (!legacy.length && !ownMasters.length && !withCopies.length) return;
  try {
    // Only with a token already in hand. This also runs from the cadence tick, and a token request there is a
    // sign-in popup attempt with no user gesture behind it. Every interactive caller obtains a token first.
    if (!tokenValid()) { _driveReconcileDone = false; return; }   // a token-less tick must not use up the reconcile (A11)
    const token = _accessToken;
    // Every step below reads a 404 or an absence as "gone". Under another (or an unknown) account everything is
    // absent, so nothing runs until the account is positively the links' own; the next sweep tries again.
    if (!(await accountReady())) { _driveReconcileDone = false; return; }
    if (disconnectedSince(epoch)) return;

    if (legacy.length) {
      const owned = await listMyDiagrams();
      if (disconnectedSince(epoch)) return;
      // Someone else's file (`listedFileNotOwned`: ownedByMe false, or unset on a fresh invite) is never un-flagged
      // into an own master (A8, C10). A Shared-Drive item (ownedByMe always unset) counts as yours, as before.
      const ids = new Set((owned || []).filter((f) => !listedFileNotOwned(f)).map((f) => f.id));
      const ownedToUnflag = new Set(importsToUnflag(legacy.map(([id, s]) => ({ id, fileId: s.fileId, imported: true })), ids));
      for (const [id, s] of legacy) {
        if (ownedToUnflag.has(id)) {
          s.imported = false;   // own master mis-flagged → sync in place
        } else {
          s.sharedSource = { fileId: s.fileId, canEdit: null, lastRevisionId: s.headRevisionId || null, lastPushedAt: 0, conflict: false };
          s.fileId = null; s.imported = false; s.headRevisionId = null; s.lastHash = null;   // own master created on next save
        }
        persistState(id, s);
      }
    }

    const now = Date.now();
    const tabById = new Map((pctx.getAllTabs ? pctx.getAllTabs() : []).map((t) => [t && t.id, t]));
    for (const [id, s] of ownMasters) {
      if (now - (s.lastSavedAt || 0) <= RECONCILE_FRESH_MS) continue;   // just saved → a create can lag files.get; skip
      let dead = false;
      try {
        const meta = await remoteMeta(s.fileId, token);
        if (disconnectedSince(epoch)) return;
        if (meta && meta.trashed) dead = true;                            // user trashed it in Drive → re-save as a fresh master
        else if (!isRecognizedDgfMaster(meta, DGF_MIME)) dead = true;     // exists but NOT a .dgf master (legacy .json / foreign) → recreate
        // else: a live `.dgf` master (even if listMyDiagrams lagged/paginated past it) → KEEP, never duplicate.
        else if (revisionMoved(s.headRevisionId, meta.headRevisionId) && !s.conflict && !s.upstreamChanged) {
          // Saved from another device (or Slot, which keeps its own storage) since this tab last synced. Own masters
          // are not polled, so the tab read "Synced" and Sync now said "already up to date" over a stale canvas
          // (review 2026-10-15, A5). Clean → Refresh, which pulls it in place; edited here too → Review.
          const tab = tabById.get(id);
          const clean = !s.dirty && !!tab && hashMatches(s.lastHash, dataForTab(tab));
          if (clean) s.upstreamChanged = true; else s.conflict = true;
        }
      } catch (e) {
        if (healDecision(e && e.status, { imported: false, reason: e && e.reason }) === 'recreate') dead = true;   // 404 gone / 403 no-access
        // network / 5xx / 401 → leave the link as-is for a later session
      }
      if (dead) {
        s.fileId = null; s.lastHash = null; s.headRevisionId = null; s.modifiedTime = null;   // dead link → recreate next sweep
        detachFromOldMaster(s);   // ...in My Drive (C6)
        persistState(id, s);
      }
    }

    await reconcileCopyLinks(entries, token);
    notify();
  } catch (e) { noteError('drive:reconcile', e); /* a list / probe failure just leaves the links as-is — synced interactively or on a later session */ }
}

/**
 * Probe every tab's fan-out COPIES the same way `reconcileDriveLinks` probes own masters, and either PRUNE the dead
 * ones or stamp `verifiedAt` on the live ones.
 *
 * Why this has to exist: a copy pointer had no self-heal anywhere. `fanOutToCopies` swallowed a dead copy
 * (`catch { continue }`) and `ensureMyDriveBackup` skipped re-minting on the mere PRESENCE of a `mydrive-backup`
 * entry — so deleting a backup mirror in Drive's own UI left a pointer that (a) never came back and (b) kept
 * rendering a green "My Drive" chip (`hasVerifiedMyDriveBackup` now requires the stamp this sets). Pruning here
 * means the very next `ensureMyDriveBackup` re-creates the mirror, because `reconcileDriveLinks` runs FIRST in
 * `syncAllDiagrams` and in `saveTabsToDrive`.
 *
 * `deadCopyDecision` is strict on purpose: only a 404 or an explicit `trashed:true` drops a pointer. A 403 (a
 * Shared-Drive permission change) or a network blip must NEVER unlink a live copy other people may be editing.
 * A freshly-pushed copy is skipped by the same `RECONCILE_FRESH_MS` guard the master probe uses, since a just-created
 * file can lag `files.get`.
 */
async function reconcileCopyLinks(entries, token) {
  const now = Date.now();
  for (const [id, s] of entries) {
    if (!s.copies || !s.copies.length) continue;
    let changed = false;
    for (const copy of [...s.copies]) {
      if (!copy || !copy.fileId) continue;
      if (now - (copy.lastPushedAt || 0) <= RECONCILE_FRESH_MS) continue;   // just written → a create can lag files.get
      let drop = false;
      try {
        const meta = await remoteMeta(copy.fileId, token);
        if (deadCopyDecision({ trashed: !!(meta && meta.trashed) }) === 'drop') drop = true;
        // alive → the chip may claim it. Re-stamped at most hourly: stamping on every reconcile persisted every tab's
        // state (and re-serialised the whole session) each time for nothing new (audit 2026-09-23).
        else if (!copy.verifiedAt || now - copy.verifiedAt > 60 * 60 * 1000) { copy.verifiedAt = now; changed = true; }
      } catch (e) {
        if (deadCopyDecision({ status: e && e.status }) === 'drop') drop = true;
        // 403 / network / 5xx → leave the pointer alone; a later reconcile retries.
      }
      if (drop) { s.copies = removeCopy(s.copies, copy.fileId); changed = true; }
    }
    if (changed) persistState(id, s);
  }
}

/** Content-hash of a diagram's save-relevant fields - the EXACT basis doSave uses for dedupe, so the heal can
 *  tell "this remote file IS my diagram" from "they diverged". */
function dataHash(d) {
  return strongHash(dataHashBasis(d));
}
function dataHashBasis(d) {
  return JSON.stringify({ g: d.graph, n: d.name, t: pctx.normalizeDiagramType(d.type), m: !!d.mappingMode });
}
/** The dedupe baseline for a tab that was just filled from Drive: the hash of what a save of THAT TAB would write, not
 *  of the file as read. The tab can carry another name ("Plan 2" beside an open "Plan", the name a pull kept) and its
 *  graph comes back compacted, and the name is in the hash: Drive's own bytes as the baseline made the next sweep write
 *  the file back with no edit, under the tab's name (review 2026-10-15, A1). Falls back to `data` with no such tab. */
function loadedHash(id, data) {
  const raw = dataHash(data);
  let h = raw;
  const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
  try { if (tab) h = dataHash(dataForTab(tab)); } catch (e) { noteError('drive:loaded-hash', e); }
  if (h !== raw) _loadedFrom.set(h, raw);
  return h;
}
/** Sanitise a Drive file read for a tab and return what it dropped (sanitizeGraphJSON's counts). The load then says
 *  so through `skipReport`, as a file or a `#diagram=` link does: a file a newer release wrote lost its unknown shapes
 *  on this build with no word (B2 follow-up). Throws as sanitizeGraphJSON does. */
function sanitizeForTab(data) {
  const stats = {};
  pctx.sanitizeGraphJSON(data.graph, { stats });
  return stats;
}
/** The load's skip warning (json-pipeline showLoadResult), or `success` when nothing was dropped and one is given. */
function skipReport(verb, name, skipped, data, success = null, { held = false } = {}) {
  return pctx.showLoadResult(verb, name, skipped, data?.type, data?.av || null, success, { held });
}

// ── The newer-release hold (B2 follow-up, 2026-11-01) ───────────────────────────────────────────────────────────────
// A load that drops cells this build does not know from a NEWER release's file leaves a thinned graph in the tab.
// Written to Drive, it replaced the whole diagram (history kept it). `s.holdVersion` (persisted `driveHoldVersion`)
// names that release. While it is set nothing writes this tab's graph to Drive: doSaveInner returns 'held' (an explicit
// save may "Save anyway" after a confirmation), and the writers outside it (Restore, Make a copy, a Collaborate copy,
// Add to Shared Drive, Keep mine on a shared copy) check it themselves. A load that fills the tab with the whole
// diagram clears it (applyLoadHold), and so does Save anyway. Disconnect keeps it: it is about the graph, not the link.

/** Set or clear tab `id`'s hold from the load that just filled it: held when this load dropped part of a newer file,
 *  clear when it brought the whole diagram. Returns the version held, or null. */
function applyLoadHold(id, skipped, data) {
  const v = newerHoldVersion(skipped, data && data.type, data && data.av);
  const s = tabState(id);
  if ((s.holdVersion || null) !== v) { s.holdVersion = v; persistState(id, s); notify(); }
  return v;
}
/** Hold tab `id`'s Drive saves for `version` (a Replace with a thinned paste). Never clears: see replaceActiveWithJSONText. */
export function holdTabDriveSaves(id, version) {
  if (id == null || !version) return;
  const s = tabState(id);
  if (s.holdVersion === String(version)) return;
  s.holdVersion = String(version); persistState(id, s); notify();
}
/** What the held copy depends on: the version, whether this page is older than it (only a reload can read the parts),
 *  whether Refresh can bring the whole diagram back, and whether a save would replace a file that holds it. */
function holdFacts(s) {
  return {
    version: s.holdVersion,
    stale: compareSemver(s.holdVersion, pctx.appVersion) > 0,
    refreshable: !!(s.fileId || (s.sharedSource && s.sharedSource.fileId)),
    replaces: !!(s.fileId || (s.sharedSource && s.sharedSource.fileId && s.sharedSource.canEdit === true)),
  };
}
/** The one way to write a held tab as it is: an explicit save, after this confirmation. Yes clears the hold (the
 *  user accepted the thinned version); no leaves it. Never asked by an automatic save. */
async function confirmHeldSave(id, s) {
  const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
  const { title, message } = heldSaveText({ name: (tab && tab.name) || 'This diagram', ...holdFacts(s) });
  const ok = await confirmModal({ title, message, okLabel: 'Save anyway', cancelLabel: 'Cancel', tone: 'danger' });
  if (!ok) return false;
  s.holdVersion = null; persistState(id, s); notify();
  return true;
}
/** The refusal a held write outside the save engine shows (Restore, Make a copy): what it would lose, and the reload. */
function heldWriteRefusal(action, name, version) {
  showToast(`${action} paused: "${String(name || 'This diagram').slice(0, 80)}" has parts made with Diagramforce ${String(version).slice(0, 20)} that `
    + `this page could not read, so it would be saved without them. Reload the page to get the update, then try again.`, 'warning', { sticky: true });
}
// The hash of Drive's own bytes behind each loadedHash baseline, keyed by that baseline. A missing head is checked by
// reading the file, and Drive's bytes differ from the tab's save form in the name ("Plan 2") and the serialisation, so
// an unchanged file read as changed: a false Review on the first save (RA4). Runtime only: after a reload the check
// compares with lastHash alone, which fails closed.
const _loadedFrom = new Map();
/** With no head baseline: does Drive's file (`held`, as read) still hold what this tab last saved, or the content it
 *  was loaded from? */
/** Does Drive's `fileId` hold exactly one of these contents (stored hashes)? One read, with the caller's token so a
 *  background poll never prompts. Unreadable answers no, so the caller's conflict pause stands (fail closed). A write
 *  Drive took whose answer was lost left the old head behind, and the head alone then read the user's own write as
 *  someone else's (Slot's review, 2026-10-15). */
async function remoteHoldsOneOf(fileId, hashes, token) {
  const wanted = hashes.filter((h) => h != null);
  if (!wanted.length) return false;
  try {
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return false;
    const held = JSON.parse(await res.text());
    return !!(held && held.graph) && wanted.some((h) => hashMatches(h, held));
  } catch { return false; }
}
function holdsBaseline(s, held) {
  if (!held || !held.graph) return false;
  try { pctx.sanitizeGraphJSON(held.graph); } catch { return false; }   // the loaded content was sanitised before it was hashed
  return hashMatches(s.lastHash, held) || (typeof s.lastHash === 'string' && _loadedFrom.get(s.lastHash) === dataHash(held));
}
/** Does a STORED hash (s.lastHash, sharedSource.openedHash) describe this data? Values saved before 1.24.13 are the
 *  old 32-bit numbers, so they are checked with the old formula: no tab rewrites its file just because the hash
 *  changed. */
function hashMatches(stored, d) {
  if (stored == null || !d) return false;
  return typeof stored === 'number' ? hashStr(dataHashBasis(d)) === stored : dataHash(d) === stored;
}

/**
 * Reconcile EVERY open own-master tab's Drive link against the user's ACTUAL owned files, so the three storage
 * views all agree with Drive reality (the chip-honesty fix). Without this, a diagram genuinely in My Drive shows
 * "My Drive" OFF because THIS browser's tab carried a null/stale `fileId` (created on another device, or never
 * re-linked) - and the next save would CREATE A DUPLICATE instead of updating the existing file.
 *
 * SAFETY (adversarial-review hardening): a tab only ADOPTS a same-named file when (a) the file is OWNED by the
 * user (ownedByMe filter - never a foreign shared `.dgf`) AND (b) its CONTENT matches the local tab. On a match
 * we set `lastHash` so the immediate sweep dedupe-SKIPS the write (no revision, no clobber). On a mismatch we do
 * NOT adopt - the tab stays unlinked and a later save creates a fresh master (a recoverable duplicate is far
 * safer than silently overwriting a newer remote version). Stale-pointer CLEARING stays with the probe-based
 * reconcileDriveLinks (recently-saved guarded), so a lagged list never false-clears a valid link.
 * Run when a manager opens + before a sign-in sweep. Opportunistic on the token; skips imported/shared-source tabs.
 */
export async function reconcileTabDriveLinks() {
  // Opportunistic: only with a valid token already in hand - never pop a sign-in on a manager open (that would
  // hang/annoy). The sign-in / enableAutosync sweep runs this right after obtaining a token, so the heal still
  // happens; a manager opened before any token shows last-known chips until the next sweep.
  if (!isDriveConfigured() || !tokenValid()) return;
  const token = _accessToken;
  const epoch = _driveEpoch;   // see reconcileDriveLinks
  let owned;
  try { owned = await listMyDiagrams(); } catch (e) { noteError('drive:link-heal', e); return; }
  if (disconnectedSince(epoch)) return;
  // Backup mirrors carry a visible '[Backup] ' prefix so a user scanning Drive's own UI can't mistake one for
  // the working diagram (they used to share its exact name - the delete-the-wrong-file trap, CR). Mirrors from
  // before the prefix are healed HERE: the listing already holds names + stamps, so it's one fire-and-forget
  // metadata PATCH per stale mirror, once per sign-in, no extra reads.
  for (const f of owned || []) {
    if (f && f.appProperties && f.appProperties.dfBackupOf && f.name && !isBackupPrefixed(f.name)) {
      fetch(`${API}/${encodeURIComponent(f.id)}?supportsAllDrives=true`, {
        method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `${BACKUP_PREFIX}${f.name}` }),
      }).catch(() => { /* best-effort - the next sign-in retries */ });
    }
  }
  owned = (owned || []).filter((f) => f && f.ownedByMe !== false && !(f.appProperties && (f.appProperties.dfBackupOf || f.appProperties.dfEditShareOf || f.appProperties.dfCopyOf)));   // own masters only — never a foreign shared file, a My-Drive backup mirror, a recipient-editable share copy, or a published Shared-Drive copy (each shares the master's NAME, so the name-match heal must skip them)
  // Belt-and-braces for copies minted BEFORE the appProperties stamps existed: never adopt a file that some open tab
  // already accounts for as a fan-out copy or an upstream source. A Shared-Drive copy has the master's exact name AND
  // byte-identical content, so it passes the name match and the content verify below; adopting it silently relocates
  // the master onto the Shared Drive (nothing is ever written to My Drive again) and leaves the tab fanning out to
  // ITSELF — `fanOutToCopies` then sees its own write move the head and raises a permanent false `conflict`.
  const reserved = reservedDriveFileIds([...driveByTab.values()]);
  owned = owned.filter((f) => !reserved.has(f.id));
  const allTabs = pctx.getAllTabs ? pctx.getAllTabs() : [];
  // Only the user's OWN-master, content-bearing tabs are candidates: an imported/shared-source tab points at
  // someone else's file (never a My-Drive master), and an empty draft has nothing to link.
  const candidates = [];
  const localData = new Map();
  for (const tab of allTabs) {
    const s = tabState(tab.id);
    // A direct-edit shared tab (sharedInEdit) is linked to a colleague's file: adopting a same-name own master onto it
    // silently moved the team's edits into a private file (audit 2026-09-23, P0-9). A look-only copy links to nothing.
    if (s.imported || s.sharedSource || s.sharedInEdit || s.localOnly) continue;
    const data = dataForTab(tab);
    if (!data.graph || !(data.graph.cells && data.graph.cells.length)) continue;
    candidates.push({ id: tab.id, name: data.name, fileId: s.fileId || null });
    localData.set(tab.id, data);
  }
  // item 5: the owned listing already carries each file's `driveId` (set only when the file LIVES on a team Shared
  // Drive). The original open discarded it, so existing tabs read "My Drive" / show no glyph. Capture (or correct)
  // it onto every own-master tab here, so a manager open / sign-in sweep HEALS already-open tabs - no reopen needed.
  const ownedById = new Map(owned.map((f) => [f.id, f]));
  const decisions = reconcileTabFileLinks(candidates, owned, driveFileName);
  let changed = false;
  for (const d of decisions) {
    if (d.action !== 'adopt') continue;   // 'keep' is a no-op; the helper no longer emits 'clear'
    // Decisions are keyed by `tabId` (reconcileTabFileLinks' contract) — NOT `id`. Indexing by the wrong key
    // made `localData.get()` return undefined and `dataHash(undefined)` THROW; because that throw was outside
    // the fetch try/catch it aborted the whole sign-in sweep BEFORE any tab saved (the "tabs not synced on
    // sign-in" bug). The whole body is now guarded so a future shape mismatch degrades to "this tab didn't
    // adopt", never a dead sweep.
    try {
      // CONTENT-VERIFY: read the candidate file and only link when it IS this diagram (same content).
      const res = await fetch(`${API}/${encodeURIComponent(d.fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
      if (!res.ok) continue;
      const remote = JSON.parse(await res.text());
      if (!remote || !remote.graph) continue;
      if (disconnectedSince(epoch)) return changed;   // never re-link a tab Disconnect just cleared
      const local = localData.get(d.tabId);
      if (!local || dataHash(local) !== dataHash(remote)) continue;   // missing/diverged → do NOT adopt (never clobber a newer remote)
      const s = tabState(d.tabId);
      s.fileId = d.fileId; s.headRevisionId = d.headRevisionId || null; s.modifiedTime = null;
      s.lastHash = dataHash(local); s.imported = false;     // lastHash set → the next sweep dedupe-SKIPS (no write, no revision)
      persistState(d.tabId, s); changed = true;
    } catch (e) { noteError('drive:reconcile-decision', e); /* one bad decision must never abort the sweep — skip it, keep going */ }
  }
  // Shared-Drive capture pass (item 5): for EVERY own-master tab now linked to a real owned file, sync the tab's
  // driveDriveId to that file's driveId. Runs for adopted AND already-linked tabs, so a tab that was opened before
  // the capture existed (its driveDriveId is null) gets healed and reads "Shared Drive" across every surface.
  for (const tab of candidates) {
    const s = tabState(tab.id);
    if (!s.fileId) continue;
    const f = ownedById.get(s.fileId);
    if (!f) continue;
    const driveId = f.driveId || null;
    if ((s.driveId || null) !== driveId) { s.driveId = driveId; persistState(tab.id, s); changed = true; }
  }
  if (changed) notify();
  return changed;   // the Load pane re-renders ONLY when something changed (kills the double-load flicker)
}

/** Sync EVERY open diagram to Drive (the promise is "all diagrams", not just the active one). Skips empty tabs so
 *  blank drafts don't clutter the Drive folder. Returns `{ written, checked }` — `written` counts the tabs whose
 *  bytes actually reached Drive, NOT the loop length (the old `n++`-per-iteration counter cheerfully reported
 *  "Synced 8 diagrams ✓" when every one of them dedupe-skipped against files the user had just deleted). */
// Coalesce overlapping sweeps into ONE. The sign-in catch-up (scheduleCatchUpSave), the cadence tick, and the
// explicit signIn()/enableAutosync() sweeps can all fire close together (a re-auth's callback + the caller that
// awaits a sweep); without this they'd run concurrent passes, racing the per-tab doSaves. A skipped overlap just
// returns the in-flight promise — the next cadence tick / edit re-sweeps anything that lands mid-flight.
let _syncAllInFlight = null;
/** Before an explicit Sync now or Enable sync: a sweep already running took its tab list and data before the press,
 *  so joining it reported its count while a later edit stayed unsaved. Let it finish; the caller then runs its own. */
async function afterRunningSweep() {
  while (_syncAllInFlight) { try { await _syncAllInFlight; } catch { /* its own caller reports it */ } }
}
async function syncAllDiagrams({ fromTick = false } = {}) {
  if (_syncAllInFlight) return _syncAllInFlight;
  if (isSessionHalted()) return;   // a superseded window: see doSaveInner (A7)
  _syncAllInFlight = (async () => {
    const epoch = _driveEpoch;
    const firstOfCycle = !_driveReconcileDone;
    if (!_driveReconcileDone) { _driveReconcileDone = true; await reconcileDriveLinks(); }
    const tabs = pctx.getAllTabs ? pctx.getAllTabs() : [];
    // Adopt existing same-named Drive files for any tab whose link is stale/missing BEFORE the sweep, so a
    // re-save updates the real file instead of spawning a duplicate (and the chips read honestly afterwards).
    // Once per sweep cycle, plus whenever a content tab has NO link yet: it ran on every 2-minute tick - a 1000-row
    // files.list and a compaction of every tab each time, and a re-download of any candidate that failed the content
    // check (audit 2026-09-23). The header of reconcileTabDriveLinks always said "manager open + sign-in sweep".
    // Only a tab that HAS content and CAN sync: an empty tab or a look-only copy ran the 1000-row listing on every
    // 2-minute tick (drive review A10).
    const hasContent = (t) => {
      if (t.id === activeTabId()) return !!(pctx.graph && pctx.graph.getCells().length);
      const g = pctx.getTabGraph ? pctx.getTabGraph(t.id) : null;
      return !!(g && g.cells && g.cells.length);
    };
    const unlinked = tabs.some((t) => {
      const s = driveByTab.get(t.id);
      return !(s && (s.fileId || s.imported || s.sharedSource || s.localOnly)) && hasContent(t);
    });
    if (firstOfCycle || unlinked) await reconcileTabDriveLinks();
    let written = 0;
    let checked = 0;
    let failed = 0;   // 'error' / 'blocked' (offline, sign-in needed, an unverifiable remote): NOT up to date, and the toast must say so
    let paused = 0;   // blocked on a conflict: edited here AND changed on Drive. Review, not a connection problem (S1-9)
    let retry = false;   // a save Drive did not take (not a conflict pause or a missing sign-in, which need the user)
    let changed = 0;     // in sync with what this tab last saved, but Drive has a newer version: Refresh (A5)
    let held = 0;        // the newer-release hold: missing parts of a newer file, so not written (B2 follow-up)
    for (const tab of tabs) {
      if (disconnectedSince(epoch)) break;   // each later tab would be marked "Sign in" after Disconnect (A6)
      if (driveByTab.get(tab.id)?.pendingRename) await renameDriveMaster(tab.id, tab.name);   // renamed while signed out (A13)
      const data = dataForTab(tab);
      if (!data.graph || !(data.graph.cells && data.graph.cells.length)) continue;   // skip empty
      if (driveByTab.get(tab.id)?.localOnly) continue;   // a look-only copy: never synced, so never "up to date" (C9)
      checked++;
      const r = await doSave(tab.id, { interactive: false, data });
      if (r === 'written') written++;
      else if (r === 'held') held++;
      else if ((r === 'error' || r === 'blocked') && driveByTab.get(tab.id)?.conflict) paused++;
      else if (r === 'error' || r === 'blocked') failed++;
      else if (driveByTab.get(tab.id)?.upstreamChanged) changed++;
      if (driveByTab.get(tab.id)?.lastError) retry = true;
    }
    // Only an edit armed the tick, so an idle window never retried a failed save (A2). One more tick per failed sweep;
    // manual mode never writes on its own, so it is left to the next boundary or Sync now.
    if (disconnectedSince(epoch)) return { written, checked, failed, changed, paused, held };
    if (retry && isAutosyncOn()) scheduleAutosave();
    // Item 6 — proactive upstream-change detection (shared-source / shared copies / direct-edit). Metadata-only, no
    // writes; extracted into pollUpstreamAll so the recurring idle poll (startUpstreamPoll) runs the SAME checks even
    // when the user is just viewing (the autosave tick only fires after a local edit).
    await pollUpstreamAll({ skipIfRecent: fromTick });   // Sync now / sign-in always poll fresh
    return { written, checked, failed, changed, paused, held };
  })();
  try { return await _syncAllInFlight; } finally { _syncAllInFlight = null; }
}

// A successful sign-in / re-auth flushes whatever accumulated while the token was lapsed — the user's
// expectation ("I signed back in, save my changes"). Hooked into the LOW-LEVEL token callback so it fires for
// EVERY path (the explicit signIn button AND a silent re-auth mid-save/share), not just signIn(). Deferred so the
// caller that prompted the re-auth (e.g. an in-flight doSave) settles first; syncAllDiagrams coalesces background
// sweeps. An explicit Sync now or Enable sync waits for a running one and then sweeps again (afterRunningSweep).
let _catchUpTimer = null;
function scheduleCatchUpSave() {
  if (_catchUpTimer || !tokenValid()) return;
  _catchUpTimer = setTimeout(() => {
    _catchUpTimer = null;
    void syncAllDiagrams().catch((err) => console.error('Diagramforce: sign-in catch-up sync failed:', err));
  }, 0);
}

/**
 * The metadata-only upstream-change sweep (no writes): for every open tab, has its shared SOURCE, an editable COPY it
 * shared out, or a DIRECT-EDIT shared file it holds gained newer revisions? Each helper flags Refresh/Review and is
 * idempotent (skips already-flagged), so this is safe to run repeatedly. Reuses a live token; never prompts sign-in.
 * Driven by BOTH syncAllDiagrams (after the save sweep) and the recurring idle poll below - the latter closes the
 * "an idle sharer/receiver never polled, so a change only showed after a manual save" gap (screen 4).
 */
let _pollInFlight = false;
let _lastPollAt = 0;
async function pollUpstreamAll({ skipIfRecent = false } = {}) {
  // The interval and the autosave tick both poll on the same 2-minute cadence: while edits were being saved, every
  // file was probed twice per cycle (drive review C11). Either one skips a cycle the other has just covered.
  if (skipIfRecent && Date.now() - _lastPollAt < CADENCE_DEFAULT / 2) return;
  // Re-entrancy guard: the recurring interval AND syncAllDiagrams both drive this on the same cadence. Each check
  // reads-then-sets its flag across an `await remoteMeta`, so two overlapping sweeps could both pass the guard for
  // the same copy and double-toast. Serialising them removes that race (a skipped tick just runs next cadence).
  if (_pollInFlight) return;
  // A superseded window stops polling too: its interval kept reading every linked file's metadata, and a lost
  // direct-edit share could still promote its backup (a Drive write) behind the "open in another window" notice (A14).
  if (isSessionHalted()) return;
  const token = tokenValid() ? _accessToken : null;
  if (!token) return;
  _pollInFlight = true;
  _lastPollAt = Date.now();
  const epoch = _driveEpoch;   // each check drops its answer after a Disconnect (A6)
  try {
    const tabs = pctx.getAllTabs ? pctx.getAllTabs() : [];
    for (const tab of tabs) {
      if (disconnectedSince(epoch)) break;
      try {
        await checkSharedSourceUpstream(tab.id, token, epoch);
        await checkCopiesUpstream(tab.id, token, epoch);
        await checkDirectEditUpstream(tab.id, token, epoch);
      } catch (e) { noteError('drive:sweep-tab', e); /* per-tab best-effort; one unreadable tab never aborts the sweep */ }
    }
  } finally { _pollInFlight = false; }
}

/**
 * B2 (receiver side): proactively detect when the OWNER or another collaborator changed a Phase-B DIRECT-EDIT shared
 * file under you (s.fileId IS the shared file). upstreamNoticeDecision picks the surface:
 *   - 'conflict' (you have unsaved edits + it moved) → pause + the navbar Review (resolveMasterConflict, diff preview),
 *   - 'notice'   (someone else changed it, you're clean) → a non-blocking "X changed this file" toast + navbar Refresh,
 *   - 'rebase'   (your own save from another device, you're clean) → a quiet Refresh (no toast).
 * s.headRevisionId is the baseline (set at open); a null one is seeded only after a content check (A4).
 * s.upstreamChanged / s.upstreamAuthor are RUNTIME-only (re-detected each sweep; never persisted). Best-effort.
 */
async function checkDirectEditUpstream(id, token, epoch = _driveEpoch) {
  const s = driveByTab.get(id);
  if (!s || !s.sharedInEdit || !s.fileId) return;
  let meta = null;
  try { meta = await remoteMeta(s.fileId, token, true); }
  catch (e) {
    if (disconnectedSince(epoch)) return;   // the tab was cleared meanwhile: no promoted backup, no Refresh (A6)
    const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
    if (tab) { try { await directEditLost(id, s, dataForTab(tab), token, e); } catch (e2) { noteError('drive:direct-edit-lost', e2); } }
    return;   // moved: the next save writes your version to your own file; transient: try again next poll
  }
  if (disconnectedSince(epoch)) return;
  const head = meta && meta.headRevisionId;
  if (!head) return;
  if (s.headRevisionId == null) {
    // No baseline (the head read at open failed). Adopt today's head only when the file still holds what this tab has;
    // adopting it unchecked hid a collaborator's save, and the next write overwrote it (A4). Otherwise a baseline no
    // revision has: Refresh is offered and the next save pauses.
    let held = null;
    try { held = await fetchGraphAuthed(s.fileId); } catch { return; }   // unreadable now → the next poll
    if (driveByTab.get(id) !== s || s.headRevisionId != null || disconnectedSince(epoch)) return;   // moved on while reading
    const same = holdsBaseline(s, held);
    s.headRevisionId = same ? head : UNSEEN_HEAD;
    if (!same) s.upstreamChanged = true;
    persistState(id, s);
    if (!same) notify();
    return;
  }
  const decision = upstreamNoticeDecision({ headChanged: revisionMoved(s.headRevisionId, head), lastByMe: !!(meta.lastModifyingUser && meta.lastModifyingUser.me), hasLocalEdits: !!s.dirty });
  if (decision === 'none') {
    if (s.upstreamChanged) { s.upstreamChanged = false; s.upstreamAuthor = null; notify(); }
    return;
  }
  if (decision === 'conflict') {
    if (!s.conflict) { s.conflict = true; persistState(id, s); notify(); }   // pause autosave + navbar Review
    return;
  }
  // 'notice' (someone else) or 'rebase' (you, elsewhere) → Refresh available. The author names only the notice case.
  if (!s.upstreamChanged) {
    s.upstreamChanged = true;
    s.upstreamAuthor = decision === 'notice' ? revisionAuthorLabel(meta.lastModifyingUser) : null;
    notify();
    if (decision === 'notice' && id === activeTabId()) showToast(`${s.upstreamAuthor || 'Someone'} changed this file. Refresh to get the latest.`, 'info');
  }
}

/**
 * B2 (sharer side): proactively detect when a RECIPIENT edited a copy you shared - on the cadence sweep instead of
 * only on your NEXT save (the reported "I didn't see their change until I manually saved" gap). For each editable
 * (edit-share) copy whose Drive head moved past what we last pushed, flag `copy.conflict` - the SAME flag
 * fanOutToCopies sets - so the navbar offers Review (resolveCopyConflict, now with the side-by-side diff). Sets the
 * flag only; the user resolves at their pace. Metadata-only GET per copy; best-effort (an unreadable copy is skipped).
 */
async function checkCopiesUpstream(id, token, epoch = _driveEpoch) {
  const s = driveByTab.get(id);
  const copies = (s && s.copies) || [];
  let newlyDiverged = false;
  for (const c of copies) {
    // Shared-Drive copies too: every member of that drive can edit them, and only edit-shares were polled (B11).
    if (!c || (c.kind !== 'edit-share' && c.kind !== 'shared-drive') || !c.fileId || c.lastRevisionId == null || c.conflict) continue;
    let head = null;
    try { head = (await remoteMeta(c.fileId, token)).headRevisionId || null; } catch { continue; }
    if (disconnectedSince(epoch)) return;
    if (head && revisionMoved(c.lastRevisionId, head)) {
      // The copy holds what the master last saved or what the last push sent: a push whose answer was lost.
      const own = await remoteHoldsOneOf(c.fileId, [s.lastHash, c.pushedHash], token);
      if (disconnectedSince(epoch)) return;
      if (own) { c.lastRevisionId = head; persistState(id, s); continue; }
      c.conflict = true; newlyDiverged = true;
    }
  }
  if (newlyDiverged) {
    persistState(id, s); notify();
    const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
    showToast(`A diagram you shared was edited${tab && tab.name ? ` - "${tab.name}"` : ''}. Open it and Review to reconcile.`, 'info');
  }
}

/**
 * Has the upstream shared SOURCE (the file a tab was opened from) gained newer revisions than we've seen? Sets
 * `sharedSource.upstreamChanged` so getDriveStatus surfaces the 'refresh' state. `lastRevisionId` is the head we
 * last reconciled with (set on open / push / refresh); a null baseline (a `#gd=` view link never seeded one) is
 * recorded silently on first sight so only a SUBSEQUENT move flags. Best-effort: an unreadable source is skipped.
 *
 * LOST ACCESS (2026-10-05): an original that was unshared or deleted answered 404 on EVERY poll, forever, and the tab
 * gave no sign. Now a 404 / access-403 (`sourceAccessLost`, never during an account mismatch) stamps
 * `sharedSource.unreachableAt` (persisted; the tab glyph says so and Refresh is off), records `drive:source-unreachable`,
 * and the source is probed only ONCE per page load after that - so a restored share is noticed on the next load,
 * and clears the stamp. Transient failures (5xx, rate limits) keep the old skip-and-retry.
 */
const _lostSourcesThisLoad = new Set();
// A head baseline no real Drive revision has: "this tab never loaded this file's content" (ensureSharedWorkingCopy's
// different-fork case). revisionMoved() then always reports a move, so the save guard pauses for Review.
const UNSEEN_HEAD = 'df:unseen-content';
async function checkSharedSourceUpstream(id, token, epoch = _driveEpoch) {
  const s = driveByTab.get(id);
  let src = s && s.sharedSource;
  if (!src || !src.fileId) return;
  if (_lostSourcesThisLoad.has(src.fileId)) return;
  let head = null;
  try { head = (await remoteMeta(src.fileId, token)).headRevisionId || null; }
  catch (e) {
    if (sourceAccessLost(e && e.status, e && e.reason) && await accountReady()) {
      _lostSourcesThisLoad.add(src.fileId);   // not probed again this page load, either way
      // drive.file hides a PUBLIC file this app never opened through Drive (an anonymous #gd= open): authed reads
      // 404 while the file is alive [Likely]. Only when the anonymous read fails too is the original gone.
      let publicAlive = false;
      try { await fetchPublicGraph(src.fileId); publicAlive = true; } catch { publicAlive = false; }
      if (disconnectedSince(epoch)) return;   // it would put the cleared source back (A6)
      if (!publicAlive && !src.unreachableAt) {
        // A NEW object, not a mutation: the tab holds this same object, and persistTabDrive only re-renders the share
        // glyph when the tab's signature differs from the one it computes BEFORE applying - a mutation already shows.
        s.sharedSource = { ...src, unreachableAt: Date.now(), upstreamChanged: false };   // nothing to refresh from
        persistState(id, s); notify();
        noteError('drive:source-unreachable', e);
      } else if (publicAlive && src.unreachableAt) {
        const { unreachableAt: _gone, ...rest } = src;
        s.sharedSource = rest; persistState(id, s); notify();
      }
    }
    return;
  }
  if (disconnectedSince(epoch)) return;
  if (src.unreachableAt) {   // shared again - a new object, for the same re-render reason as above
    const { unreachableAt: _gone, ...rest } = src;
    s.sharedSource = src = rest;
    persistState(id, s); notify();
  }
  if (!head) return;
  if (src.lastRevisionId == null) {
    // Baseline silently - but only to content this tab provably opened. An anonymous open has no revision id, only
    // `openedHash`; seeding today's head unchecked hid a collaborator's change made in between, and the next
    // write-back overwrote it (drive review B4). A mismatch keeps a baseline no revision matches: Refresh is offered
    // and write-back pauses until it.
    let base = head;
    if (src.openedHash) {
      let remoteData = null;
      try { remoteData = await fetchGraphAuthed(src.fileId); } catch { return; }   // unreadable now → the next poll
      if (disconnectedSince(epoch)) return;
      if (remoteData && remoteData.graph) pctx.sanitizeGraphJSON(remoteData.graph);
      if (!remoteData || !remoteData.graph || !hashMatches(src.openedHash, remoteData)) base = UNSEEN_HEAD;
    }
    s.sharedSource = src = { ...src, lastRevisionId: base, upstreamChanged: base === UNSEEN_HEAD || !!src.upstreamChanged };
    persistState(id, s);
    if (base === UNSEEN_HEAD) notify();
    return;
  }
  const changed = revisionMoved(src.lastRevisionId, head);
  if (changed && !src.upstreamChanged) { src.upstreamChanged = true; persistState(id, s); notify(); }
  else if (!changed && src.upstreamChanged) { src.upstreamChanged = false; persistState(id, s); notify(); }
}

// ── Low-level Drive read/write (shared by master-save, copy-create, copy-update) ──
/** Read just the divergence-relevant metadata of a file. Throws a typed Error (`.status`) on failure.
 *  `trashed` + the identity fields (`name`/`mimeType`/`appProperties`) let the once-per-session reconcile tell a
 *  live `.dgf` master from a trashed file (200 + trashed:true, NOT a 404) or a stale pointer at a non-Diagramforce
 *  file (e.g. a leftover legacy `.diagramforce.json`). The divergence callers only read `headRevisionId`, so the
 *  extra fields are inert for them. */
async function remoteMeta(fileId, token, withUser = false) {
  // withUser adds lastModifyingUser (who made the head revision + the `me` flag) for B2's "X changed this file" poll;
  // omitted by default so the hot divergence-check GETs stay minimal.
  const fields = 'headRevisionId,modifiedTime,trashed,name,mimeType,appProperties' + (withUser ? ',lastModifyingUser(displayName,emailAddress,me)' : '');
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}?fields=${fields}&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw await driveError(res);
  return res.json();   // { headRevisionId, modifiedTime, trashed, name, mimeType, appProperties, lastModifyingUser? }
}

/**
 * The single Drive write path. fileId null ⇒ CREATE (multipart, in target.folderId); else ⇒ in-place
 * media UPDATE. Always returns { id, headRevisionId, modifiedTime } so the caller can re-baseline its
 * divergence tracking. Throws a typed Error (`.status`) on failure so callers map 401 → needs-signin.
 */
async function writeFile(fileId, data, target, token) {
  const jsonStr = JSON.stringify(data);
  // A create also reports `trashed`: a file made inside a folder that is in Drive's trash is in the trash too (A8).
  const FIELDS = fileId ? 'id,headRevisionId,modifiedTime' : 'id,headRevisionId,modifiedTime,trashed';
  // appProperties carry the per-file metadata the library lists WITHOUT reading each file's bytes:
  // dfType (the per-type icon) + dfShapes (the "N elements" count). Values must be strings. Both are sent on
  // every write — including in-place updates — via multipart so the count stays fresh as the diagram changes.
  // Callers may merge EXTRA appProperties via target.appProperties (e.g. a My-Drive backup tags itself dfBackupOf
  // so the Load list can hide it). Drive PATCH MERGES appProperties, so a tag set on CREATE survives in-place updates.
  const appProperties = { dfType: data.type || 'architecture', dfShapes: String(countDiagramShapes(data.graph?.cells)), ...(target && target.appProperties ? target.appProperties : {}) };
  const boundary = 'df_' + Math.abs(hashStr(jsonStr)).toString(36);
  let res;
  if (fileId) {
    // In-place UPDATE: appProperties-ONLY metadata (no name/mimeType/parents) so a file the user renamed or
    // moved in Drive keeps its name/location — only the bytes + the count/type refresh.
    res = await fetch(`${UPLOAD}/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary },
      body: multipartBody({ appProperties }, jsonStr, boundary),
    });
  } else {
    // CREATE: custom vendor MIME (set pre-prod, before any files exist) → reliable Drive "Open with" matching +
    // makes Diagramforce the default opener (not Drive's JSON viewer). The bytes are still JSON; the anonymous
    // public read (alt=media) is MIME-agnostic.
    const metadata = { name: (target && target.name) || driveFileName(data.name), mimeType: DGF_MIME, appProperties };   // target.name = system-file override (e.g. '[Backup] ...'); user masters keep driveFileName
    if (target && target.folderId) metadata.parents = [target.folderId];
    res = await fetch(`${UPLOAD}?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary }, body: multipartBody(metadata, jsonStr, boundary),
    });
  }
  if (!res.ok) throw await driveError(res);
  return res.json();
}

/** CREATE a file in the "Diagramforce" folder (writeFile's `target` minus the folder). The cached folder is never
 *  re-checked, so once the user trashed it every new file could land in the trash with it while the navbar said
 *  Synced (review 2026-10-15, A8; whether Drive takes such a create at all is not checked live, and a 404 is healed by
 *  the callers). A create that comes back `trashed` forgets the folder and runs once more in a live one. Every create
 *  into the folder goes through here: only the master's did, and backups, Keep both, Collaborate copies, clones and
 *  published masters went on into the trash (review round 2, S1-7). */
async function createInMyFolder(data, target, token) {
  const folderId = await ensureFolder(token);
  const meta = await writeFile(null, data, { ...(target || {}), folderId }, token);
  if (!folderId || !meta || !meta.trashed) return meta;
  forgetFolder();
  return writeFile(null, data, { ...(target || {}), folderId: await ensureFolder(token) }, token);
}

// ── The save engine (create first time, in-place update after) ───────────────
// interactive=true  → menu/Save-now: may pop the Google consent dialog + the Pull/Keep/Fork modal + toasts.
// interactive=false → autosave/flush: NEVER pops a dialog — on divergence it PAUSES (sets s.conflict) instead.
// flush=true        → tab close/hide: silent like autosave, but DOES fan out to shared copies.
// Returns what it DID: 'written' (bytes reached Drive) | 'uptodate' (Drive already holds this content) |
// 'skipped' (not attempted: an imported view, or a save already running) | 'held' (the newer-release hold) |
// 'blocked' (needs sign-in, a conflict pause, or an unverifiable remote) | 'error'. `syncAllDiagrams` counts the
// 'written' ones so "Synced N diagrams ✓" states a fact instead of the loop length. Existing callers ignore it.
// Saves of ONE tab run strictly one after another. `s.saving` used to be set only after the awaited guard GET, the
// token and the conflict modal, so a sweep and a flush on the same tab could both PATCH - the older snapshot could land
// last, or leave a stale baseline that raised a false conflict (audit 2026-09-23). The wrapper snapshots the data
// SYNCHRONOUSLY (the active graph can change the moment we yield) and chains the save behind any in-flight one.
/** Record a save Drive did not take: the navbar's `failed` state reads it (saveFailureText), Help > Copy diagnostics
 *  lists it, and the sweep retries while it is set. Runtime only; the next save that lands clears it (A2). */
function noteSaveFailure(s, err) {
  // `network`: fetch rejects with a TypeError when the request gets no answer. Another error with no status is not
  // "Offline" (RA6).
  s.lastError = { status: (err && err.status) || null, reason: (err && err.reason) || null, network: err instanceof TypeError, at: Date.now() };
  noteError('drive:save', err);
}

function doSave(id, opts = {}) {
  const s = tabState(id);
  const snap = { ...opts, data: opts.data || currentDiagramData(), gen: s.editGen || 0, epoch: _driveEpoch };
  const run = (s._saveChain || Promise.resolve()).catch(() => {}).then(() => doSaveInner(id, snap));
  s._saveChain = run.catch(() => {});
  return run;
}

async function doSaveInner(id, { interactive, flush = false, data: dataOverride, gen = 0, epoch = _driveEpoch } = {}) {
  const s = tabState(id);
  if (s.saving) return 'skipped';
  if (disconnectedSince(epoch)) return 'blocked';   // queued before a Disconnect (A6)
  // A window superseded by a newer one (one active window, single-window.js) writes nothing to Drive either: its new
  // revision ids could never reach the shared session, so the new window's first save hit a false conflict, and
  // "Keep both" there duplicated the file (drive review A7). The newer window syncs the same session content.
  if (isSessionHalted()) return 'blocked';
  // The newer-release hold: this tab's graph lost parts a newer release wrote, so no save may put it on Drive, nor fan it
  // out to copies or a shared source (both run below). Automatic saves stop here; an explicit one asks first. A
  // 'held' result is NOT saved: `dirty` stays as it is.
  if (s.holdVersion) {
    if (!interactive || !(await confirmHeldSave(id, s))) { notify(); return 'held'; }
  }
  // An edit that lands WHILE this save is in flight is not in `data`. Clear `dirty` only if none did - clearing it
  // unconditionally marked those edits as saved: the hide flush and the close save then skipped them, the navbar read
  // "Synced", and in manual Drive mode they never reached Drive (audit 2026-09-23).
  const unchangedSinceSnapshot = () => (s.editGen || 0) === gen;
  // A diagram OPENED from a share link (imported) is someone else's file the user may only be able to read —
  // automatic saves must NEVER push to it (that would 403 for a View share, or silently overwrite the sender's
  // master). Auto-save / sync-all / flush skip it; only an explicit (interactive) save attempts a write.
  if (!interactive && s.imported) { notify(); return 'skipped'; }   // skipped is NOT saved - leave `dirty` as it is
  // A look-only copy (an older version opened from Version history) is never saved AUTOMATICALLY: every open minted a
  // new "X (older version)" master in the user's Drive (audit 2026-09-23). An explicit save makes it a real diagram.
  if (s.localOnly) { if (!interactive) { notify(); return 'skipped'; } s.localOnly = false; }
  // Mode C (drive review B1, 1.24.12): a master-less VIEW share is the owner's diagram shown to you. No automatic save
  // may mint your copy of it until you have EDITED it (forkSharedViewOnEdit sets viewEdited). Every sweep used to mint
  // one - sign-in catch-up, Slot's hourly silent refresh, Sync now, the edit tick - for diagrams you only looked at,
  // under the original's name: the orphan / duplicate-row bug saveTabNow already guarded against. An explicit
  // (interactive) save still writes. Editable (Collab) shares keep their own eager path.
  if (!interactive && s.sharedSource && s.sharedSource.fileId && !s.fileId && s.sharedSource.canEdit !== true && !s.viewEdited) {
    notify(); return 'skipped';
  }
  // Snapshot the graph SYNCHRONOUSLY (before any await) so a tab switch mid-save can't capture the
  // wrong tab's content — pctx.graph always reflects the ACTIVE tab. dataOverride lets "sync all
  // diagrams" save a NON-active tab from its stored graph.
  const data = dataOverride || currentDiagramData();
  // Dedupe on CONTENT only — graph + name + type + mappingMode, NOT the viewport. A pan/zoom changes the
  // viewport but not the diagram; hashing the whole payload made every pan-then-save spawn a new Drive
  // revision. The viewport still rides along in the body (so it's restored) — it just doesn't, alone, save.
  // ONE formula (`dataHash`) for every writer of s.lastHash: doSave here, reconcileTabDriveLinks' adopt, and
  // publishTabsToSharedDrive. They had drifted, so an adopt's "lastHash set → the next sweep dedupe-SKIPS" never
  // actually skipped (it compared a normalized hash against an un-normalized one) and re-wrote the file for nothing.
  const hash = dataHash(data);

  // Content-hash dedupe — skip the MASTER write (and the divergence GET below) entirely if nothing changed
  // since the last save. Only meaningful once a file exists. BUT the fan-out targets (shared copies + the
  // upstream Shared File source) may still be behind — e.g. the master already autosaved this change on a
  // periodic tick (which doesn't fan out). So on an interactive save / flush, still push to those targets even
  // when the master itself is up to date, so "Edit access writes back to the source" isn't starved by the tick.
  // Not while a CONFLICT is up: the remote moved, and "matches what we last wrote" is not "in sync". Falling through
  // lets the guard below re-detect it, so an interactive Review can still pull the remote after the user undid their
  // own change back to the synced content (it used to answer "Already up to date" and strand the amber state).
  if (s.fileId && hashMatches(s.lastHash, data) && !s.conflict) {
    s.lastError = null;   // Drive holds this content: whatever failed before no longer matters
    if (unchangedSinceSnapshot()) {
      s.dirty = false;
      pctx.onDriveTabSaved?.(id);   // content matches Drive → this tab is in sync; clear its UI dirty dot
    }
    // The master is already up to date, but two things may still be missing: a Shared-Drive file's private My-Drive
    // backup (created lazily + one-time), and the fan-out to shared copies / the upstream source (the tick that
    // synced the master doesn't fan out). Do both when a token is in hand - the sweep reuses its cached token; an
    // interactive save may prompt. Without this, the backup is starved: the tick keeps the master in sync, so every
    // interactive/flush save dedupe-skips here and never reaches the write-success backup call.
    const needsFanOut = shouldFanOut({ interactive, flush }) && (s.copies.length || (s.sharedSource && s.sharedSource.fileId));
    if (s.driveId || needsFanOut) {
      let tok = tokenValid() ? _accessToken : null;
      if (!tok && interactive) { try { tok = await getToken({ prompt: '' }); } catch { tok = null; } }
      if (tok) {
        await ensureMyDriveBackup(id, data, tok);   // no-op unless this is a Shared-Drive file missing its backup
        if (needsFanOut) await fanOutAll(id, data, tok, interactive);
      }
    }
    notify();
    // Honest only because `reconcileDriveLinks` has already probed this master (syncNow / signIn / saveTabsToDrive all
    // run it first). Without that probe this line claimed "up to date" against a file deleted in Drive.
    if (interactive) showToast('Already up to date', 'info');
    return 'uptodate';   // distinct from 'skipped' (nothing was even attempted) - callers report it as in sync
  }

  let token = tokenValid() ? _accessToken : await tokenAfterReconnect();
  if (!token) {
    if (!interactive) { s.needsSignin = true; notify(); return 'blocked'; }   // autosave never pops a dialog
    // prompt:'' — GIS shows consent only on the genuine FIRST grant and skips it once Google remembers it
    // (forcing 'consent' re-prompted the grant after every reload/token lapse — the reported re-auth bug).
    try { token = await getToken({ prompt: '' }); }
    catch (e) {
      if (/access_denied|popup|closed|cancel/i.test(e.message)) { showToast('Google sign-in cancelled.', 'info'); return 'blocked'; }
      showError(e.message); return 'blocked';
    }
  }

  // Pre-save lost-update guard: did the MASTER move on Drive since our last sync (another device)?
  // We only reach here with a real local change to push (dedupe above), so the GET is well-bounded.
  // With no baseline (the head read at open failed) it runs too, checking by content below. It used to be skipped, and
  // that write went out blind (review 2026-10-15, A4). A promoted backup (no hash either) is the user's own mirror.
  if (s.fileId && (s.headRevisionId || s.lastHash != null || s.sharedInEdit)) {
    let remote = null;
    try {
      remote = await remoteMeta(s.fileId, token);
    } catch (e) {
      if (disconnectedSince(epoch)) return 'blocked';
      // 401 → re-auth prompt.
      if (e && e.status === 401) { _accessToken = null; s.needsSignin = true; notify(); if (interactive) showError('Google sign-in expired - click the Drive icon to sign in again.'); return 'blocked'; }
      // Lost access to a shared / Shared-Drive file: its private My-Drive backup becomes the working master.
      if (!s._healing && (await directEditLost(id, s, data, token, e) || await promoteBackupOnAccessLoss(id, s, data, token, e))) {
        s._healing = true;
        try { return await doSaveInner(id, { interactive, flush, data, gen, epoch }); } finally { s._healing = false; }
      }
      // 404/403 = the master is GONE (trashed/deleted in Drive, or access lost). Don't defer forever (which would
      // leave the diagram permanently "synced" but absent) — clear the dead link and fall through to a fresh
      // CREATE, the same self-heal the write-path catch does. (`healDecision` only recreates for an own master.)
      // A different (or unknown) Google account 404s on everything - never heal on its word.
      if (healDecision(e && e.status, { imported: !!s.imported, sharedInEdit: !!s.sharedInEdit, reason: e && e.reason }) === 'recreate' && await accountReady()) {
        s.fileId = null; s.headRevisionId = null; s.modifiedTime = null; s.lastHash = null;
        detachFromOldMaster(s);   // the re-created master lives in My Drive (C6)
      } else {
        // FAIL CLOSED on anything else (network blip / 5xx / 429): we could NOT verify the remote base, so we must
        // NOT overwrite — that would be the silent cross-device clobber this guard prevents. Defer; the navbar says the
        // save failed, and the sweep re-arms the tick to retry (A2).
        noteSaveFailure(s, e); notify();
        if (interactive) showError('Could not check the latest version on Google Drive - please try again.');
        return 'blocked';
      }
    }
    if (disconnectedSince(epoch)) return 'blocked';
    if (remote && remote.trashed) {
      // In Drive's trash: writes still land there, so the navbar said "Synced" until the trash emptied and the file
      // was gone (drive review C7). Treat it like a deleted master: a shared / Shared-Drive one promotes its backup,
      // an own one is re-created in My Drive (as the reconcile already does), anything else pauses.
      const gone = Object.assign(new Error('in Drive trash'), { status: 404, reason: 'notFound' });
      if (!s._healing && await promoteBackupOnAccessLoss(id, s, data, token, gone)) {
        s._healing = true;
        try { return await doSaveInner(id, { interactive, flush, data, gen, epoch }); } finally { s._healing = false; }
      }
      if (healDecision(404, { imported: !!s.imported, sharedInEdit: !!s.sharedInEdit }) === 'recreate' && await accountReady()) {
        s.fileId = null; s.headRevisionId = null; s.modifiedTime = null; s.lastHash = null;
        detachFromOldMaster(s);
        remote = null;   // the write below is a create: no revision to compare
      } else {
        if (interactive) showError('This diagram is in the Google Drive trash. Restore it there to keep saving to it.');
        return 'blocked';
      }
    }
    if (remote && !s.headRevisionId) {
      // No baseline: does Drive still hold what this tab last synced? Yes → that head (read before the content) is the
      // baseline. No, or no hash to compare → a baseline no revision has, so the check below reports a move.
      let held = null;
      try { held = await fetchGraphAuthed(s.fileId); } catch (e) { if (!disconnectedSince(epoch)) { noteSaveFailure(s, e); notify(); } return 'blocked'; }
      if (disconnectedSince(epoch)) return 'blocked';
      s.headRevisionId = holdsBaseline(s, held) ? (remote.headRevisionId || null) : UNSEEN_HEAD;
      persistState(id, s);
    }
    if (remote && revisionMoved(s.headRevisionId, remote.headRevisionId)) {
      // Drive already holds exactly this content: the move is this tab's own write whose answer was lost. Adopt its
      // head as the baseline, and the dedupe path below the re-entry finishes as up to date (fan-out included).
      if (await remoteHoldsOneOf(s.fileId, [hash], token)) {
        if (disconnectedSince(epoch)) return 'blocked';
        s.headRevisionId = remote.headRevisionId || null; s.lastHash = hash; s.conflict = false;
        persistState(id, s);
        return doSaveInner(id, { interactive, flush, data, gen, epoch });   // in the tab's save chain: not doSave
      }
      if (disconnectedSince(epoch)) return 'blocked';
      if (!interactive) { s.conflict = true; notify(); return 'blocked'; }   // autosave/flush pause — no silent clobber
      const proceed = await resolveMasterConflict(id, data, hash, token);
      if (proceed !== 'keep') return 'blocked';   // pull/fork handled inside; dismiss aborts. 'keep' falls through to overwrite.
    }
  }
  if (disconnectedSince(epoch)) return 'blocked';

  s.saving = true; s.needsSignin = false; _savingCount++; _saveStartedAt = Date.now(); notify();   // _savingCount drives the navbar spin for ANY tab
  try {
    const wasNew = !s.fileId;
    // On CREATE of a tab opened FROM a shared source, the new file is the recipient's own editable working copy of
    // that shared diagram. Stamp the upstream source id so the Load list can collapse the working copy + the original
    // to ONE row even after this tab is closed (when the open-tab linkage is gone). writeFile merges appProperties and
    // Drive PATCH preserves them, so it survives in-place updates.
    const sharedFromProps = (wasNew && s.sharedSource && s.sharedSource.fileId)
      ? { appProperties: { dfSharedFrom: s.sharedSource.fileId, dfSharedEdit: s.sharedSource.canEdit ? '1' : '0' } }
      : null;
    // The master always lives in My Drive (createInMyFolder: a trashed folder is replaced, A8).
    const meta = wasNew ? await createInMyFolder(data, sharedFromProps, token) : await writeFile(s.fileId, data, {}, token);
    s.saving = false; _savingCount = Math.max(0, _savingCount - 1);
    // Disconnected while the write was in flight: Drive has the content, but the tab stays as Disconnect left it,
    // unlinked (A6). It used to take the file id back here, so the tab was linked again behind a cleared navbar.
    if (disconnectedSince(epoch)) { notify(); return 'blocked'; }
    s.fileId = meta.id; s.headRevisionId = meta.headRevisionId || null; s.modifiedTime = meta.modifiedTime || null;
    s.conflict = false; s.lastSavedAt = Date.now(); s.lastHash = hash; s.lastError = null;
    s.upstreamChanged = false; s.upstreamAuthor = null;   // this write is the head now: nothing newer to refresh from
    if (wasNew) s.pendingRename = false;   // a new file is created under the tab's current name
    const allSaved = unchangedSinceSnapshot();
    if (allSaved) s.dirty = false;
    persistState(id, s); notify();
    if (allSaved) pctx.onDriveTabSaved?.(id);   // this tab's content reached Drive → clear its UI dirty dot (any tab, not just active)
    if (interactive) showToast(wasNew ? 'Now syncing to Google Drive ✓' : 'Synced to Google Drive ✓', 'success');
    // A Shared-Drive-resident file ALSO gets a private My-Drive backup mirror (if missing) so it's in the user's own
    // Drive too. Run it on EVERY successful write - NOT under shouldFanOut - because the interactive/flush path is
    // rarely reached for a file the cheap autosync tick keeps in sync (the next interactive save then dedupe-skips).
    // The backup's own guards make it a no-op for non-Shared-Drive files and a one-time create otherwise.
    await ensureMyDriveBackup(id, data, token);
    // Fan out to shared copies + the upstream Shared File source — only on interactive saves + the close/hide
    // flush (not the autosave tick). The user's own master above is always saved regardless.
    if (shouldFanOut({ interactive, flush })) {
      await fanOutAll(id, data, token, interactive);
    }
    return 'written';
  } catch (err) {
    s.saving = false; _savingCount = Math.max(0, _savingCount - 1);
    if (disconnectedSince(epoch)) { notify(); return 'blocked'; }
    if (err && err.status === 401) { _accessToken = null; s.needsSignin = true; notify(); if (interactive) showError('Google sign-in expired - click the Drive icon to sign in again.'); return 'blocked'; }
    // A CREATE (no fileId) that 404s: the cached "Diagramforce" folder is gone. Forget it, so the heal retry below
    // finds or makes a live one instead of targeting the dead parent again.
    if (!s.fileId && err && err.status === 404) forgetFolder();
    // Lost access to a shared / Shared-Drive file: its private My-Drive backup becomes the working master.
    if (!s._healing && (await directEditLost(id, s, data, token, err) || await promoteBackupOnAccessLoss(id, s, data, token, err))) {
      s._healing = true;
      try { return await doSaveInner(id, { interactive, flush, data, gen, epoch }); } finally { s._healing = false; }
    }
    // Self-heal a dead/inaccessible OWN master: a 404 (file trashed/deleted in Drive) or 403 (we lost access
    // to a file we created — e.g. a prior OAuth grant) means the stored fileId is a dead link. Rather than fail
    // forever and keep showing a false "synced", clear the link and retry ONCE as a CREATE so the user's work
    // lands as a fresh master. `_healing` guards against an infinite loop if the CREATE also fails.
    if (!s._healing && healDecision(err && err.status, { imported: !!s.imported, sharedInEdit: !!s.sharedInEdit, reason: err && err.reason }) === 'recreate' && await accountReady()) {
      s._healing = true;
      s.fileId = null; s.headRevisionId = null; s.modifiedTime = null; s.lastHash = null;
      detachFromOldMaster(s);   // the re-created master lives in My Drive (C6)
      persistState(id, s); notify();
      // doSaveInner, not doSave: this runs INSIDE the tab's save chain, and queueing behind itself would deadlock.
      try { return await doSaveInner(id, { interactive, flush, data, gen, epoch }); }
      finally { s._healing = false; }
    }
    noteSaveFailure(s, err);
    notify();
    console.error('Diagramforce: Sync to Drive failed:', err);
    if (interactive) showError('Could not sync to Google Drive: ' + (err?.message || 'see console for details.'));
    return 'error';
  }
}

// ── Divergence resolution: the Pull / Keep / Fork modal + its outcomes ────────
/** Generic 3-way conflict dialog. Resolves to 'pull' | 'keep' | 'fork' | null (dismissed).
 *  Takes the BA-friendly `conflictActions(...)` object: an `intro` (the situation, in plain words) plus a
 *  label + a one-line `*Desc` consequence for each option, rendered as a list so a non-technical user can see
 *  what each button does before clicking. `summaryHtml` is still honoured as a fallback for any older caller. */
function showConflictModal({ title, intro, summaryHtml, pullLabel, pullDesc, keepLabel, keepDesc, forkLabel, forkDesc, localPreview = null, remotePreview = null }) {
  return new Promise((resolve) => {
    let result = null;
    // The three options are a SELECTION (radio), not instant actions: picking one highlights the preview card(s) it
    // will USE, then Cancel / Confirm at the bottom act on the choice. `uses` = which side(s) survive: keep → yours,
    // fork → both, pull → the Google Drive version. Order keep · fork · pull.
    const opts = [
      { act: 'keep', label: keepLabel, desc: keepDesc, uses: 'local' },
      { act: 'fork', label: forkLabel, desc: forkDesc, uses: 'local remote' },
      { act: 'pull', label: pullLabel, desc: pullDesc, uses: 'remote' },
    ].filter((o) => o.label);
    // Grid tracks the ACTUAL option count (a refresh dialog drops "Keep mine" → 2 columns, not a gap in a fixed 3).
    const optsHtml = opts.length
      ? `<div class="df-conflict__opts" role="radiogroup" style="grid-template-columns:repeat(${opts.length},1fr)">${opts.map((o) => `<button type="button" class="df-conflict__opt" role="radio" aria-checked="false" data-act="${o.act}" data-uses="${o.uses}"><strong>${o.label}</strong>${o.desc ? `<span>${o.desc}</span>` : ''}</button>`).join('')}</div>`
      : '';
    // Phase C: side-by-side preview cards (yours vs Google Drive) - a diff-highlighted thumbnail (green=added,
    // amber=changed) + author · time · shape count, so the choice is informed. Only when BOTH previews are supplied
    // AND the thumbnail renderer is wired (it degrades to the text-only modal otherwise - e.g. an unreadable remote).
    const hasPreview = !!(localPreview && remotePreview && pctx.renderThumbnail);
    const shapesLabel = (n) => `${n || 0} shape${(n || 0) === 1 ? '' : 's'}`;
    const cardHtml = (key, head, p) => `
      <div class="df-conflict__card" data-card="${key}">
        <div class="df-conflict__card-head">${escHtml(head)}</div>
        <div class="df-conflict__thumb" data-thumb="${key}"></div>
        <div class="df-conflict__card-meta">${escHtml(p.by || '')}${p.by && p.when ? ' · ' : ''}${escHtml(p.when || '')}<br><strong>${shapesLabel(p.shapes)}</strong></div>
      </div>`;
    const previewHtml = hasPreview
      ? `<div class="df-conflict__preview">${cardHtml('local', 'Your diagram', localPreview)}${cardHtml('remote', 'Google Drive diagram', remotePreview)}</div>`
      : '';
    const { body, footer, close } = buildModal({
      title, className: 'df-conflict-modal', width: hasPreview ? '560px' : '500px', zIndex: 10001, showClose: false,
      bodyStyle: 'padding:16px 20px',
      bodyHtml: `<p style="margin:0 0 14px;color:var(--text-secondary);line-height:1.5">${intro || summaryHtml || ''}</p>${previewHtml}${optsHtml}`,
      // Confirm is brand-amber (--accent, filled, dark text), not blue: resolving a conflict is a significant,
      // potentially-overwriting action, so it reads as elevated. Disabled until an option is picked.
      footerHtml: '<button class="df-modal__btn" data-act="cancel" style="margin-right:auto">Cancel</button>' +
        '<button class="df-modal__btn df-modal__btn--accent" data-act="confirm" disabled>Confirm</button>',
      onClose: () => resolve(result),   // Esc / backdrop / Cancel → null (decide later; the conflict stays on the navbar)
    });
    if (hasPreview) {
      for (const [key, p] of [['local', localPreview], ['remote', remotePreview]]) {
        const slot = body.querySelector(`[data-thumb="${key}"]`);
        if (!slot) continue;
        try { slot.appendChild(pctx.renderThumbnail({ cells: (p.graph && p.graph.cells) || [] }, 150, 96, p.diff)); }
        catch { /* preview is best-effort; the choice still works without it */ }
      }
    }
    let selected = null;
    const confirmBtn = footer.querySelector('[data-act="confirm"]');
    body.querySelectorAll('.df-conflict__opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        selected = btn.dataset.act;
        const uses = (btn.dataset.uses || '').split(' ');
        body.querySelectorAll('.df-conflict__opt').forEach((b) => { const on = b === btn; b.classList.toggle('is-selected', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
        body.querySelectorAll('.df-conflict__card').forEach((c) => c.classList.toggle('is-selected', uses.includes(c.dataset.card)));
        confirmBtn.disabled = false;
      });
    });
    confirmBtn.addEventListener('click', () => { if (selected) { result = selected; close(); } });
    footer.querySelector('[data-act="cancel"]').addEventListener('click', () => { result = null; close(); });
  });
}

/**
 * The MASTER changed on another device. Ask Pull / Keep / Fork. Returns 'keep' to tell doSave to
 * overwrite the remote with local; 'pull'/'fork'/null are handled here (doSave then aborts its write).
 */
/**
 * Open Drive `data` as a NEW tab linked to the master `fileId`, then unlink the ORIGINAL tab (it becomes a
 * local-only backup of whatever it held). The single path for "the Drive content becomes your working tab;
 * your prior content stays as a backup" — shared by the master-conflict *pull* and a revision *restore*.
 * Runs the untrusted-source chain (sanitize → version-check → onImport). Returns true on success, false if
 * the version-warning was declined. The import model always spawns a NEW tab, which is why we transfer the
 * linkage rather than mutate the old tab in place. `alreadyValidated` lets a caller that MUST sanitize +
 * version-check BEFORE its own irreversible step (e.g. restore's writeFile) do so without a double prompt.
 */
async function adoptDriveFileIntoNewTab({ oldTabId, data, fileId, copies, label, token, alreadyValidated = false, headRevisionId, skipped = null }) {
  if (!data || !data.graph || !data.type) throw new Error('unreadable');
  if (!alreadyValidated) {
    pctx.sanitizeGraphJSON(data.graph, { stats: skipped });   // `skipped`: the caller's counts, for its skip warning
    const ok = await pctx.checkVersionWarning(data.av || null, data.name || label || 'Diagram', data);
    if (!ok) return false;
  }
  // #7: keep a pulled/restored diagram in its tab group (the .dgf carries the group meta written at save time).
  pctx.onImport(label || data.name || 'Diagram', pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode, null, data.group || null);
  const newId = activeTabId();
  const ns = tabState(newId);
  if (skipped) applyLoadHold(newId, skipped, data);   // before the open boundary's save a frame later
  const old = oldTabId ? driveByTab.get(oldTabId) : null;
  // The adopted file is the SAME master the old tab synced to, so the new tab syncs exactly like it did: NOT
  // `imported`. That flag makes every automatic save skip the tab, so after a Restore or a Pull the edits never reached
  // Drive while the navbar read "Synced" (audit 2026-09-23, P0-8). A Mode B (direct-edit shared) tab stays Mode B, and
  // a Shared-Drive master keeps its drive, or a later rename / access-loss path would treat it as a private own file.
  ns.fileId = fileId; ns.imported = false; ns.copies = copies || []; ns.dirty = false; ns.conflict = false;
  ns.sharedInEdit = old && old.sharedInEdit ? { ...old.sharedInEdit } : null;
  ns.driveId = (old && old.driveId) || null;
  keepDriveName(newId, ns, data.name);   // "Plan (Drive)", or "Plan 2" beside another "Plan": saves keep "Plan" (RA2)
  // The content IS Drive's, so the next sweep must not write it straight back as a no-op revision.
  ns.lastHash = loadedHash(newId, data);
  // Baseline = the revision the CONTENT came from, read before (or returned with) the content. Reading the head AFTER
  // the content let a collaborator's save in between become the baseline without ever being loaded - the next save
  // then overwrote it with no conflict prompt.
  if (headRevisionId !== undefined) ns.headRevisionId = headRevisionId || null;
  else { try { ns.headRevisionId = (await remoteMeta(fileId, token)).headRevisionId || null; } catch { ns.headRevisionId = null; } }
  persistState(newId, ns);
  if (oldTabId && oldTabId !== newId) {
    // Original tab → a local-only backup of what it held. Only unlinked, the next sync created a NEW master for it: a
    // duplicate of the diagram next to the restored one (drive review A6).
    clearTabDriveState(oldTabId);
    const o = tabState(oldTabId); o.localOnly = true; persistState(oldTabId, o);
  }
  notify();
  return true;
}

/** Phase C: build the Review modal's two preview cards. Fetches the REMOTE version's content + its head-revision
 *  author/date, and diffs each side against the other so the thumbnails highlight what's added/changed. Best-effort:
 *  returns {} on any failure, so the modal degrades to the text-only options. */
async function buildConflictPreviews({ localData, remoteFileId, token, localBy = 'you', localWhen = 'just now', remoteByFallback = null }) {
  try {
    const remoteData = await fetchGraphAuthed(remoteFileId);
    if (!remoteData || !remoteData.graph || !localData || !localData.graph) return {};
    let by = remoteByFallback, when = '';
    try {
      const res = await fetch(`${API}/${encodeURIComponent(remoteFileId)}?fields=modifiedTime,lastModifyingUser(displayName,emailAddress,me)&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
      if (res.ok) { const m = await res.json(); by = revisionAuthorLabel(m.lastModifyingUser) || by; when = formatRelativeTime(Date.parse(m.modifiedTime)) || ''; }
    } catch { /* meta is best-effort */ }
    const lg = localData.graph, rg = remoteData.graph;
    // Two-card Review: each card highlights its own added + changed. Drop removedCells - a cell removed here is the
    // OTHER card's `added`, so ghosting it would double-show the same shape (green on one card, red ghost on the other).
    const noGhost = (d) => ({ added: d.added, removed: d.removed, changed: d.changed });
    return {
      localPreview: { graph: lg, shapes: countDiagramShapes(lg.cells), by: localBy, when: localWhen, diff: noGhost(diffGraphs(rg, lg)) },
      remotePreview: { graph: rg, shapes: countDiagramShapes(rg.cells), by, when, diff: noGhost(diffGraphs(lg, rg)) },
    };
  } catch { return {}; }
}

async function resolveMasterConflict(id, localData, localHash, token) {
  const s = tabState(id);
  const preview = await buildConflictPreviews({ localData, remoteFileId: s.fileId, token });
  const choice = await showConflictModal({ ...conflictActions('master'), ...preview });
  if (choice === 'pull') {
    try {
      // Baseline FIRST, then the content (see adoptDriveFileIntoNewTab): a save landing between the two reads then
      // shows up as a conflict on the next save instead of being overwritten unseen.
      let baseHead = null;
      try { baseHead = (await remoteMeta(s.fileId, token)).headRevisionId || null; } catch { baseHead = null; }
      const data = await fetchGraphAuthed(s.fileId);
      if (!data || !data.graph || !data.type) { showError('Could not load the Google Drive version.'); return null; }
      if (id === activeTabId() && pctx.onReplaceActive) {
        // B3: "Keep Google Drive" replaces YOUR screen with the Drive version IN PLACE (one tab), not a new tab.
        // The user explicitly chose Drive's over theirs (Keep both is the keep-yours option); the tab stays linked
        // to the same file + re-baselines so the next edit saves cleanly on top.
        const skipped = sanitizeForTab(data);
        const ok = await pctx.checkVersionWarning(data.av || null, data.name || 'Diagram', data);
        if (!ok) return null;
        if (id !== activeTabId()) { showToast('You switched diagrams, so the Google Drive version was not loaded.', 'info'); return null; }
        pctx.onReplaceActive(data.name || 'Diagram', pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode, { adoptName: true });
        keepDriveName(id, s, data.name);
        s.conflict = false; s.dirty = false; s.lastHash = loadedHash(id, data); s.headRevisionId = baseHead;
        s.upstreamChanged = false; s.upstreamAuthor = null;   // the canvas now IS the Drive head: nothing left to refresh
        persistState(id, s); notify();
        const held = applyLoadHold(id, skipped, data);   // the whole diagram clears a hold, a thinned one sets it
        skipReport('Loaded', data.name || 'Diagram', skipped, data, 'Switched to the Google Drive version ✓', { held: !!held });
      } else {
        // Non-active tab (rare) → fall back to a new tab so we never replace the wrong canvas.
        const skipped = {};
        const ok = await adoptDriveFileIntoNewTab({ oldTabId: id, data, fileId: s.fileId, copies: s.copies, label: `${(data && data.name) || 'Diagram'} (Drive)`, token, headRevisionId: baseHead, skipped });
        if (ok) skipReport('Loaded', data.name || 'Diagram', skipped, data, 'Loaded the Google Drive version into a new tab ✓', { held: !!newerHoldVersion(skipped, data.type, data.av) });
      }
    } catch { showError('Could not load the Google Drive version.'); }
    return null;
  }
  if (choice === 'fork') {
    try {
      const meta = await createInMyFolder(localData, null, token);
      s.fileId = meta.id; s.headRevisionId = meta.headRevisionId || null; s.modifiedTime = meta.modifiedTime || null;
      s.conflict = false; s.dirty = false; s.lastHash = localHash; s.lastSavedAt = Date.now();
      // The newer version is the OLD file's: the new one has nothing to refresh from. Left set, it read "A newer
      // version is on Google Drive" right after the Review (review round 2, S1-8).
      s.upstreamChanged = false; s.upstreamAuthor = null;
      detachFromOldMaster(s, { keepCopies: false });   // a new private diagram, not the old (maybe shared) file (B7)
      persistState(id, s); notify();
      showToast('Saved as a new Google Drive diagram ✓', 'success');
    } catch { showError('Could not save a new copy to Google Drive.'); }
    return null;
  }
  if (choice === 'keep') { s.conflict = false; return 'keep'; }   // doSave overwrites the remote
  return null;                                                    // dismissed → leave as-is
}

/**
 * Push the master to each shared copy — "push but never clobber". For each copy, compare its head
 * revision to what we last pushed: unchanged → overwrite with the master; changed (the recipient
 * edited it) → flag it conflicted (surfaced in the Share Manager + the navbar) and DON'T overwrite.
 */
/** A file that LIVES on a team Shared Drive (s.driveId set) is not in the user's personal My Drive. Mirror it into
 *  My Drive as a PRIVATE backup copy (kind:'mydrive-backup', tagged dfBackupOf so the Load list hides it) so the
 *  "every diagram → your Google Drive" promise holds + they keep a copy if they lose Shared-Drive access. Created
 *  ONCE (when missing); thereafter it's a normal fan-out copy that the save sweep keeps current. Best-effort: a
 *  failure just leaves it to the next interactive save. The Shared-Drive file stays the MAIN (edits save there). */
async function ensureMyDriveBackup(id, data, token) {
  const s = tabState(id);
  // A backup mirror is for a master that ISN'T in the user's own My Drive: a team Shared-Drive file (s.driveId) OR a
  // Phase-B direct-edit shared file (s.sharedInEdit - foreign-owned but writable). Both risk loss of access, so we
  // keep a private My-Drive copy. An own My-Drive master needs none.
  if ((!s.driveId && !s.sharedInEdit) || !s.fileId) return;
  if ((s.copies || []).some((c) => c && c.kind === 'mydrive-backup')) return;     // already mirrored
  try {
    const meta = await createInMyFolder(data, { name: driveBackupFileName(data.name), appProperties: { dfBackupOf: s.fileId } }, token);   // '[Backup] ' prefix - visibly NOT the working diagram in Drive's UI (CR)
    s.copies = upsertCopy(s.copies, { fileId: meta.id, kind: 'mydrive-backup', label: 'My Drive backup', lastRevisionId: meta.headRevisionId || null, lastPushedAt: Date.now(), verifiedAt: Date.now(), conflict: false });
    persistState(id, s); notify();
  } catch (e) { console.warn('Diagramforce: My-Drive backup create failed', e); }   // retry on the next save
}

/** Access to a shared file (Mode B) or a team Shared-Drive master is GONE (404, or a 403 whose reason is not a rate
 *  limit or a full Drive). Promote the tab's private My-Drive backup mirror to be its working master: un-stamp it (so
 *  the Load list shows it as a normal diagram), drop the "[Backup] " name, relink the tab, and say so. This is what
 *  sync-model.md always documented; the code instead forked a NEW private file (Mode B) or a duplicate master (a
 *  Shared-Drive own file) and kept presenting it as the shared one (audit 2026-09-23). Returns true when promoted. */
async function promoteBackupOnAccessLoss(id, s, data, token, err, { quiet = false } = {}) {
  if (!s || !s.fileId || !(s.sharedInEdit || s.driveId)) return false;
  if (healDecision(err && err.status, { reason: err && err.reason }) !== 'recreate') return false;   // not access loss
  if (!(await accountReady())) return false;   // another (or an unknown) account: the file is not gone, just not visible
  const bk = (s.copies || []).find((c) => c && c.kind === 'mydrive-backup');
  let backupId = bk && bk.fileId;
  if (!backupId) { try { backupId = await findBackupFileId(s.fileId, token); } catch { backupId = null; } }
  if (!backupId) return false;
  try {
    const res = await fetch(`${API}/${encodeURIComponent(backupId)}?supportsAllDrives=true`, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: driveFileName(data.name), appProperties: { dfBackupOf: null } }),   // null deletes the key
    });
    if (!res.ok) return false;
  } catch { return false; }
  const wasShared = !!s.sharedInEdit;
  s.fileId = backupId; s.sharedInEdit = null; s.driveId = null;
  s.headRevisionId = null; s.modifiedTime = null; s.lastHash = null; s.conflict = false;
  s.copies = removeCopy(s.copies, backupId);
  persistState(id, s); notify();
  if (!quiet) showToast(`You no longer have access to ${wasShared ? 'the shared' : 'the Shared Drive copy of'} "${data.name || 'this diagram'}". Your own copy in My Drive is now the one you edit.`, 'warning', { duration: 9000 });
  return true;
}

/** A directly edited share (Mode B) this account can no longer write. Your version becomes your own diagram: the
 *  promoted backup mirror, or with no backup a new My-Drive master on this save. If Drive still lets you READ the file,
 *  the owner made it view-only (B12): the original stays attached as a view, so Refresh still brings in their changes;
 *  it used to read as "no access". If not, access is gone (B8): before, with no backup, every save failed with "Could not
 *  check the latest version" and the navbar stayed pending, and the upstream poll swallowed the 404. Returns true when
 *  the tab moved (the caller retries the save). Only on a verified account (accountReady). */
async function directEditLost(id, s, data, token, err) {
  if (!s || !s.sharedInEdit || !s.fileId) return false;
  if (!sourceAccessLost(err && err.status, err && err.reason) || !(await accountReady())) return false;
  const original = s.fileId;
  const by = s.sharedInEdit.sharedBy || null;
  const name = (data && data.name) || 'this diagram';
  let viewHead = null;
  try { viewHead = (await remoteMeta(original, token)).headRevisionId || null; } catch { viewHead = null; }
  if (!(await promoteBackupOnAccessLoss(id, s, data, token, err, { quiet: true }))) {
    s.fileId = null; s.headRevisionId = null; s.modifiedTime = null; s.lastHash = null; s.conflict = false;
    detachFromOldMaster(s, { keepCopies: false });
    // Your version differs from the original. Unmarked, the view-only case read as an unedited view, which no background
    // save may copy into your Drive, so the retry skipped while the toast said "your own copy in My Drive" (S1-5).
    // Access gone attaches no view, so nothing guards the retry there: marked anyway, the flag outlived the new master.
    if (viewHead) s.viewEdited = true;
  }
  if (viewHead) s.sharedSource = { fileId: original, canEdit: false, lastRevisionId: viewHead, lastPushedAt: 0, conflict: false, sharedBy: by || undefined };
  persistState(id, s); notify();
  showToast(viewHead
    ? `${by || 'The owner'} made "${name}" view-only for you. Your version is now your own copy in My Drive; Refresh brings in their changes.`
    : `You no longer have access to the shared "${name}". Your version is now your own diagram in My Drive.`, 'warning', { duration: 9000 });
  return true;
}

async function fanOutToCopies(id, data, token, interactive) {
  const s = tabState(id);
  let changed = false;
  for (const copy of [...s.copies]) {   // snapshot: a dead copy is spliced out of s.copies mid-loop
    let remote = null;
    try {
      remote = await remoteMeta(copy.fileId, token);
      // The user deleted this copy in Drive's own UI. Drop the dead pointer rather than swallowing the error
      // forever: a pruned `mydrive-backup` is re-minted by the very next ensureMyDriveBackup, and a pruned copy
      // stops rendering a chip that claims a file which no longer exists.
      if (deadCopyDecision({ trashed: !!(remote && remote.trashed) }) === 'drop') { s.copies = removeCopy(s.copies, copy.fileId); changed = true; continue; }
    } catch (e) {
      // A 404 under another (or an unknown) account says nothing about the copy (A4): keep the pointer.
      if (deadCopyDecision({ status: e && e.status }) === 'drop' && await accountReady()) { s.copies = removeCopy(s.copies, copy.fileId); changed = true; }
      continue;   // 403 / network / 5xx → unreadable now, keep the pointer and try next time
    }
    // A My-Drive backup is a PRIVATE one-way mirror (the user never edits it directly), so always overwrite it -
    // skip the recipient-edited conflict guard that protects genuine shared copies from a clobber.
    if (copy.kind !== 'mydrive-backup' && revisionMoved(copy.lastRevisionId, remote.headRevisionId)) {
      // The copy holds what this save pushes, or what the last push sent: the move is a push whose answer was lost.
      if (await remoteHoldsOneOf(copy.fileId, [dataHash(data), copy.pushedHash], token)) {
        copy.lastRevisionId = remote.headRevisionId || null; copy.conflict = false; changed = true;
      } else {
        if (!copy.conflict) { copy.conflict = true; changed = true; }             // recipient edited → never clobber
        continue;
      }
    }
    // Already holds this content (nobody changed it, checked above): no write. Every explicit save rewrote every copy,
    // a new revision each time, and recipients saw "changed" notices for nothing (drive review B15).
    if (hashMatches(copy.pushedHash, data)) continue;
    try {
      const meta = await writeFile(copy.fileId, data, null, token);
      copy.lastRevisionId = meta.headRevisionId || null; copy.lastPushedAt = Date.now(); copy.verifiedAt = Date.now(); copy.conflict = false; changed = true;
      copy.pushedHash = dataHash(data);
      if (copy.writeBlocked) delete copy.writeBlocked;
    } catch (e) {
      noteError('drive:fan-out', e);
      // Refused for good (e.g. your Shared-Drive role dropped to commenter): the row said "in sync" while nothing
      // reached the copy (drive review B11). Say so until a save gets through again. A transient failure just retries.
      if (e && e.status === 403 && sourceAccessLost(e.status, e.reason) && !copy.writeBlocked) { copy.writeBlocked = true; changed = true; }
    }
  }
  if (changed) { persistState(id, s); notify(); }
  if (interactive && s.copies.some((c) => c.conflict)) showToast('A shared copy was edited - open Share to review.', 'info');
}

/** Push the just-saved master out to ALL downstream/upstream Drive targets: the user's published shared COPIES
 *  and the upstream Shared File SOURCE. Called only on interactive saves + the close/hide flush (shouldFanOut),
 *  including from the dedupe path so a target that's behind the master still catches up. */
async function fanOutAll(id, data, token, interactive) {
  const s = tabState(id);
  if (s.copies.length) await fanOutToCopies(id, data, token, interactive);
  if (s.sharedSource && s.sharedSource.fileId) await pushToSharedSource(id, data, token, interactive);
}

/** Does the signed-in user have WRITER permission on a file? Used to decide whether edits to a tab opened from
 *  a `#gd=` share may be pushed back to the upstream source. Returns false on any read error (fail safe). */
/** true / false from Drive's `capabilities.canEdit`; false also when this account cannot reach the file (404 /
 *  no-access 403); null when Drive could not be asked (5xx, rate limit, network). Every failure used to answer false,
 *  which pinned an editable (Collab) share as view-only for good after one blip (drive review B4). */
async function canEditFile(fileId, token) {
  try {
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}?fields=capabilities(canEdit)&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) { const e = await driveError(res); return sourceAccessLost(e.status, e.reason) ? false : null; }
    const j = await res.json();
    return j.capabilities && typeof j.capabilities.canEdit === 'boolean' ? j.capabilities.canEdit : null;
  } catch { return null; }
}

/**
 * Shared File fan-out: push the user's edits BACK to the upstream file the diagram was opened from — but only
 * when they have writer permission (a View share never touches the sender's file) and the source hasn't moved
 * under them ("push but never clobber", like copies). The user's own My Drive master is always saved separately
 * (doSave above); this is the optional write-back to the shared source. Permission is detected lazily + cached.
 */
async function pushToSharedSource(id, data, token, interactive) {
  const s = tabState(id);
  let src = s.sharedSource;
  if (!src || !src.fileId) return;
  if (src.canEdit == null) {
    const ce = await canEditFile(src.fileId, token);
    if (ce == null) return;   // Drive could not say → ask again on the next push
    // A new object, not a mutation: the tab's share glyph re-renders only on a changed signature (gotchas-drive).
    s.sharedSource = src = { ...src, canEdit: ce }; persistState(id, s); notify();
  }
  // No baseline yet (an anonymous #gd= open learns no revision id): never push. Pushing with none overwrote
  // collaborators unseen (drive review B4). The upstream poll sets a baseline only to content this tab provably
  // opened (checkSharedSourceUpstream, `openedHash`), and the next push compares against it.
  if (src.canEdit && !src.lastRevisionId) return;
  let moved = false;
  if (src.canEdit && src.lastRevisionId) {
    let remote = null;
    try { remote = await remoteMeta(src.fileId, token); } catch { return; }   // unreadable now → try next time
    moved = revisionMoved(src.lastRevisionId, remote.headRevisionId);
  }
  const decision = sharedSourcePushDecision({ canEdit: !!src.canEdit, moved });
  if (decision === 'skip-readonly') return;                       // view-only: edits live in My Drive only
  if (decision === 'flag-conflict') {
    if (!src.conflict) { src.conflict = true; persistState(id, s); notify(); }
    // Only a fork writes back, and Refresh never pulls into a fork: it opens the latest elsewhere (RA5).
    if (interactive) showToast('The original changed, so your edits stay in your copy. Use Refresh to open the latest.', 'info');
    return;
  }
  if (hashMatches(src.pushedHash, data)) return;   // the source already holds this content (B15)
  try {
    const meta = await writeFile(src.fileId, data, null, token);
    src.lastRevisionId = meta.headRevisionId || null; src.lastPushedAt = Date.now(); src.conflict = false;
    src.pushedHash = dataHash(data);
    persistState(id, s); notify();
  } catch (e) { noteError('drive:push-copy', e); /* leave for the next push */ }
}

/** Menu "Save to Google Drive" / navbar click — interactive (may prompt) + toasts. */
export async function saveToDrive() {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return; }
  if (!pctx.graph) return;
  return doSave(activeTabId(), { interactive: true });
}

const diagramsOf = (n, of) => `${n} of ${of} diagram${of === 1 ? '' : 's'}`;
/** The sweep's Review and Refresh counts in words, or '' (shared by Enable sync and Sync now, S1-9). */
function sweepNotice({ checked, written, changed, paused, held = 0 }) {
  const synced = written ? ` (${written} synced)` : '';
  if (paused) return `${diagramsOf(paused, checked)} changed on Google Drive and here${synced} - open ${paused === 1 ? 'it' : 'each one'} and use Review.`;
  // Not "up to date": a held tab was not written at all (B2 follow-up). The Drive menu on that tab says what to do.
  if (held) return `${diagramsOf(held, checked)} not saved to Google Drive${synced}: ${held === 1 ? 'it is' : 'they are'} missing parts made with a newer version of Diagramforce. Open ${held === 1 ? 'it' : 'each one'} and see the Drive menu.`;
  if (changed) return `${diagramsOf(changed, checked)} changed on Google Drive${synced} - use Refresh to get the latest.`;
  return '';
}

/** "Enable sync" — interactive sign-in, turn auto-sync on, and sync ALL open diagrams now
 *  (the promise is every diagram, not just the active one). */
export async function enableAutosync() {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return; }
  try { await getToken({ prompt: '' }); }   // prompt:'' — consent only on first grant; no re-prompt after reload
  catch (e) { if (!/access_denied|popup|closed|cancel/i.test(e.message)) showError(e.message); return; }
  localStorage.setItem(LS.autosync, '1');
  notify();
  await afterRunningSweep();
  _driveReconcileDone = false;   // a fresh connect re-checks Drive state (catches files deleted/moved out-of-band)
  try {
    const res = await syncAllDiagrams();
    const { written, checked, failed } = res;
    // "Already up to date" only when every diagram actually is: offline, every dirty tab failed closed and this still
    // said so (audit 2026-09-23). Nor while a diagram waits on Refresh or Review: A5's count was ignored here (S1-9).
    const notice = sweepNotice(res);
    if (failed) showError(`Auto-sync is on, but ${failed} of ${checked} diagram${checked === 1 ? '' : 's'} could not be synced yet - they will retry.`);
    else if (notice) showToast(`Auto-sync is on. ${notice}`, 'info');
    else showToast(written
      ? `Auto-sync on - ${written} diagram${written === 1 ? '' : 's'} synced to Google Drive ✓`
      : `Auto-sync on - all ${checked} diagram${checked === 1 ? '' : 's'} already up to date ✓`, 'success');
  } catch (err) {
    console.error('Diagramforce: initial sync-all failed:', err);
    showError('Auto-sync is on, but the initial sync hit an error - see console.');
  }
  try { await pctx.templatesBackupApi?.syncWithDrive?.(); } catch (e) { noteError('drive:templates-sync', e); /* templates sync is best-effort */ }
}
export function disableAutosync() {
  localStorage.setItem(LS.autosync, '0');
  if (_autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
  notify();
}

/** Fully DISCONNECT Google Drive (the user is done with it / wants out of the red re-auth loop): forget the
 *  token + auto-sync AND clear every tab's Drive link, so the app reverts to the grey "not connected" state.
 *  The user's files stay untouched in their Drive - reconnecting + saving (or opening from the Drive library)
 *  re-establishes the links. */
export function disconnectDrive() {
  _driveEpoch++;   // whatever is still waiting on Drive drops its answer (A6)
  _accessToken = null; _tokenExpiry = 0;
  if (_refreshTimer) { clearTimeout(_refreshTimer); _refreshTimer = null; }
  // CLEAR the key (not set '0'): an explicit Disconnect is a full reset, NOT a "manual mode" choice. Leaving '0'
  // would make a later reconnect PRESERVE off (getToken only defaults ON when the key is unset), but a fresh
  // connect from the not-connected state must default auto-sync ON. removeItem returns us to the pristine
  // first-run state so the next sign-in re-defaults ON. (A deliberate auto-sync OFF while connected lives in
  // disableAutosync, which correctly keeps '0' so a token-lapse re-auth preserves it.)
  localStorage.removeItem(LS.autosync);
  try { localStorage.removeItem(LS.account); } catch { /* private mode */ }   // the next account is adopted cleanly
  _accountMismatch = null; _accountVerified = false;
  forgetUserEmail();   // the next account's Organisation is its own (S1-6)
  if (_autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
  stopUpstreamPoll();
  _driveReconcileDone = false;   // a future reconnect re-checks Drive state from scratch
  for (const id of [...driveByTab.keys()]) clearTabDriveState(id);   // clearTabDriveState persists + we notify below
  notify();
}

/** Re-authorise after the ~1 h token lapses (clicking the red icon). Usually no consent
 *  screen — Google remembers the grant. Resumes auto-sync of all diagrams on success. */
export async function signIn({ silent = false } = {}) {
  // silent (Slot boot only): 'none' never shows a screen - a refusal is logged, not shown, and the UI stays as it
  // was, which is the red icon asking for the click a browser would have needed anyway.
  try { await getToken({ prompt: silent ? 'none' : '' }); }
  catch (e) {
    if (silent) { console.info('Diagramforce: silent Drive reconnect declined', e && e.message); return; }
    if (!/access_denied|popup|closed|cancel/i.test(e.message)) showError(e.message);
    return;
  }
  notify();
  // A fresh sign-in always re-checks Drive state and syncs everything not in sync (the user's expectation on
  // login), not only when auto-sync is already on. Reset the once-per-session reconcile guard so the dead-link
  // probe re-runs — this is what recreates masters whose files were deleted/trashed in Drive while we were away.
  _driveReconcileDone = false;
  try { await syncAllDiagrams(); } catch (err) { console.error('Diagramforce: resume sync failed:', err); }
  try { await pctx.templatesBackupApi?.syncWithDrive?.(); } catch (e) { noteError('drive:templates-sync', e); /* templates sync is best-effort */ }
}

// ── Autosave (Phase 2 + redesign) ────────────────────────────────────────────
let _autosaveTimer = null;
let _hiddenFlushWired = false;
function wireHiddenFlush() {
  if (_hiddenFlushWired) return;
  _hiddenFlushWired = true;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushDriveSave(); });
  // Slot, wake: the refresh due before expiry is late (page timers do not fire while the Mac sleeps). When the page shows
  // again or the network returns with the token lapsed or about to, refresh now instead of waiting for the overdue timer.
  const refreshIfDue = () => {
    if (!isInSlot() || !_accessToken || _silentRefresh || Date.now() < _tokenExpiry - 60000) return;
    if (document.visibilityState === 'hidden') return;
    void refreshSilently();
  };
  document.addEventListener('visibilitychange', refreshIfDue);
  window.addEventListener('online', refreshIfDue);
}

// Back online: retry what failed while offline, instead of waiting for the next edit or tick (A2). Auto-sync only (manual
// mode never writes on its own), and only when a tab has something to send.
let _onlineRetryWired = false;
function wireOnlineRetry() {
  if (_onlineRetryWired) return;
  _onlineRetryWired = true;
  window.addEventListener('online', () => {
    if (!tokenValid() || !isAutosyncOn()) return;
    if (![...driveByTab.values()].some((st) => st && (st.lastError || st.dirty))) return;
    void syncAllDiagrams({ fromTick: true }).catch((e) => noteError('drive:online-retry', e));
  });
}

// Schedules a save `cadence` ms after the FIRST unsaved edit (periodic, not per-keystroke
// debounce) so a long editing burst still gets saved on the cadence. 'onclose' = only flush.
// The tick sweeps EVERY open non-empty tab (syncAllDiagrams), not just the active one — the user's
// directive is "every open diagram is saved to My Drive when connected". The per-tab content-hash
// dedupe (doSave) means only genuinely-changed tabs actually write, so the sweep stays quota-cheap.
// Recurring metadata-only upstream poll, INDEPENDENT of edits + the auto-sync toggle. The autosave setTimeout only
// arms on a local edit, so an idle sharer/receiver never detected an upstream change until their next manual save
// (screen 4). This interval runs pollUpstreamAll every cadence while connected; it only READS metadata (no writes,
// no sign-in prompt) and each check is idempotent, so it's quota-cheap and never spams. Started on token success,
// cleared on disconnect (mirrors _autosaveTimer's lifecycle).
let _upstreamPollTimer = null;
function startUpstreamPoll() {
  if (_upstreamPollTimer) return;
  _upstreamPollTimer = setInterval(() => { void pollUpstreamAll({ skipIfRecent: true }); }, CADENCE_DEFAULT);
}
function stopUpstreamPoll() {
  if (_upstreamPollTimer) { clearInterval(_upstreamPollTimer); _upstreamPollTimer = null; }
}

function scheduleAutosave() {
  if (_autosaveTimer) return;
  // Single fixed cadence now (the picker was removed for one 2-min default + always-on work-ending saves). Ignore
  // any STALE df.gdrive.cadence value a pre-update session may have stored (30000 / 300000 / 'onclose').
  const ms = CADENCE_DEFAULT;
  _autosaveTimer = setTimeout(() => {
    _autosaveTimer = null;
    void syncAllDiagrams({ fromTick: true });
  }, ms);
}

/** Called by tabs.js on each REAL graph edit. Marks the active tab dirty; auto-saves it
 *  on the cadence when auto-sync is on (lazy-creating its Drive file on first write). */
export function notifyDriveChange() {
  const id = activeTabId();
  const s = tabState(id);
  const auto = isAutosyncOn();
  if (!auto && !s.fileId) return;     // not tracked & auto-sync off → ignore
  const wasDirty = s.dirty;
  s.dirty = true; s.editGen = (s.editGen || 0) + 1;   // editGen: see doSaveInner's unchangedSinceSnapshot
  // This runs on every graph 'change' (a 30-shape drag fires ~30 per frame). The status can only change when the tab
  // turns unsaved, so re-render the sync control then and not per event (review C12).
  if (!wasDirty) notify();
  if (!auto) return;                  // manual mode: reflect "unsaved", but don't auto-write
  scheduleAutosave();
  wireHiddenFlush();
}

/** Flush a pending auto-save NOW (tab switch / page hide). No dialog. INDEPENDENT of the auto-sync toggle: a work
 *  boundary must never lose the active tab's edits, so it flushes whenever a token is live + the tab is dirty - even
 *  in manual Drive mode (where the periodic tick is off). Unlike the tick, the flush DOES fan out to shared copies. */
export function flushDriveSave() {
  if (_autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
  const id = activeTabId();
  const s = driveByTab.get(id);
  // Return the in-flight save promise so callers that care (e.g. the Save & Export manager opening on the active
  // tab) can re-read the chips AFTER the flush sets/creates the file — otherwise the active row's "My Drive" chip
  // lags one open. Fire-and-forget callers (tab switch, visibilitychange) just ignore the return.
  // Queued behind an in-flight save (doSave chains per tab) instead of skipped: the in-flight one holds an OLDER
  // snapshot, so skipping lost the edits a work boundary exists to keep.
  if (s && s.dirty && _accessToken) return doSave(id, { interactive: false, flush: true });
  return Promise.resolve();
}

/** True when Drive already holds exactly this tab's current content (same hash basis as the save dedupe, no conflict
 *  pending). Only then is the browser archive written at close a redundant copy that storage-pressure eviction may
 *  shed: a dirty tab closed while the token lapsed, a conflict pause or a 5xx keeps its edits ONLY in that archive
 *  (drive review 2026-10-05, C1). */
export function tabDriveClean(id) {
  const s = driveByTab.get(id);
  if (!s || !s.fileId || s.conflict || !s.lastHash || s.localOnly) return false;
  const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
  if (!tab) return false;
  try { return hashMatches(s.lastHash, dataForTab(tab)); } catch { return false; }
}

/** Save a SPECIFIC tab to My Drive NOW - independent of the auto-sync toggle + the dirty flag - for the work
 *  boundaries the user expects to never lose work: opening a non-empty diagram, and closing a tab. (Switch uses
 *  flushDriveSave on the still-active outgoing tab.) Passes the tab's OWN data via dataForTab, so a background
 *  (non-active) close saves its own content, not the active graph. No-op when not signed in / no token (boundaries
 *  never pop a sign-in), the tab is empty, or it's already in sync (doSave's hash dedupe skips the write). */
export function saveTabNow(id) {
  if (!_accessToken) return Promise.resolve();                    // connected-only; never prompts at a boundary
  const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
  if (!tab) return Promise.resolve();
  const s = driveByTab.get(id);
  // (No `s.saving` early return: doSave queues behind an in-flight save, which holds an OLDER snapshot than this one.)
  // Mode C: an un-forked VIEW (Copy) share (sharedSource set, no own master yet) mints NOTHING at a boundary - it
  // forks only on a real EDIT (forkSharedViewOnEdit). Without this, opening/closing a view you only LOOKED at would
  // re-create the orphan working copy A1 deliberately removed.
  if (s && s.sharedSource && s.sharedSource.fileId && !s.fileId) return Promise.resolve();
  if (s && s.localOnly) return Promise.resolve();   // a look-only copy (see doSaveInner)
  // A clean tab already linked to Drive (e.g. you just OPENED a synced master) needs no write - skip the redundant
  // boundary PATCH that would otherwise spend an API call + a Drive revision on every open of an unchanged file. A
  // NEW import (no fileId) or a DIRTY tab still saves (that's the whole point of the boundary).
  // Not the dirty dot alone: Save to Browser cleared it (until review D13 removed that modal), and a close right after
  // skipped the Drive save, leaving the edit only in the browser (drive review A11). `s.dirty` is set by every edit
  // and cleared only by a Drive save.
  // (Not the hash alone either: a just-opened file's raw content can hash differently from the loaded tab.)
  if (s && s.fileId && !s.dirty && (!tab.dirty || tabDriveClean(id))) return Promise.resolve();
  const data = dataForTab(tab);
  if (!data || !data.graph || !(data.graph.cells && data.graph.cells.length)) return Promise.resolve();   // skip empty
  return doSave(id, { interactive: false, flush: true, data }).catch(() => {});
}

/** Manual one-shot "Sync now": push EVERY open non-empty tab to My Drive immediately, for a user who wants a full
 *  sync on demand. Also the Drive icon's right-click action. Prompts sign-in if the token has lapsed (an explicit
 *  user action, so a dialog is fine); does NOT flip the auto-sync toggle (getToken's first-connect default only fires
 *  when the key is UNSET, and a manual-mode user's key is '0'). Reuses the `syncAllDiagrams` sweep signIn runs.
 *
 *  Re-arms `_driveReconcileDone` first. That latch makes `reconcileDriveLinks` — the ONLY thing that notices a file
 *  deleted in Drive's own UI — run at most once per page load, so an explicit "sync now" mid-session used to compare
 *  local hashes against links it never re-verified and report everything synced while the Drive folder sat empty.
 *  An explicit user sync must always re-check Drive. (`saveTabsToDrive` calls reconcileDriveLinks directly, same idea.) */
export async function syncNow() {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return; }
  try { await getToken({ prompt: '' }); }
  catch (e) {
    if (/access_denied|popup|closed|cancel/i.test(e.message)) { showToast('Google sign-in cancelled.', 'info'); return; }
    showError(e.message); return;
  }
  await afterRunningSweep();
  _driveReconcileDone = false;
  try {
    const res = await syncAllDiagrams();
    const { written, checked, failed } = res;
    // A conflict pause is not a connection problem: it was counted as failed and blamed the connection while the
    // navbar said Review (S1-9).
    const notice = sweepNotice(res);
    if (!checked) showToast('Nothing to sync yet - add some shapes to a diagram first.', 'info');
    else if (failed) showError(`${failed} of ${checked} diagram${checked === 1 ? '' : 's'} could not be synced to Google Drive${written ? ` (${written} synced)` : ''} - check your connection and try again.`);
    else if (notice) showToast(notice, 'info');
    else if (!written) showToast(`All ${checked} diagram${checked === 1 ? '' : 's'} already up to date on Google Drive ✓`, 'success');
    else showToast(`Synced ${written} of ${checked} diagram${checked === 1 ? '' : 's'} to Google Drive ✓`, 'success');
  } catch (err) {
    console.error('Diagramforce: Sync now failed:', err);
    showError('Sync hit an error - see console for details.');
  }
}

// ── Phase 1: OPEN ──────────────────────────────────────────────────────────────
/** Pick a Diagramforce file from the user's Drive (Google Picker) and load it. */
export async function openFromDrive({ title, sharedFirst, fileId = null } = {}) {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return; }
  if (pickerBlockedInSlot()) { pickerUnavailableInSlot(); return; }
  try {
    let token = tokenValid() ? _accessToken : null;   // reuse a still-valid token → no re-prompt within the hour
    if (!token) token = await getToken({ prompt: '' });
    const { apiKey, clientId } = googleConfig();
    await loadScript(GAPI_SRC);
    await new Promise((resolve, reject) => gapi.load('picker', { callback: resolve, onerror: reject }));

    // setAppId(<project number>) is MANDATORY for drive.file — it binds the picked
    // file's access grant to this Cloud project; without it the follow-up files.get
    // 404s (validated in Phase 0). The project number is the client-id prefix.
    const appId = clientId.split('-')[0];
    const myView = new google.picker.DocsView(google.picker.ViewId.DOCS)
      .setMimeTypes(PICKER_MIMES)
      .setMode(google.picker.DocsViewMode.LIST);
    // "Shared with me" — lets a recipient of a privately-shared (`type:user`/`type:domain`) link
    // find the file, which isn't in their own Drive. Owner-open still uses the first (My Drive) tab.
    const sharedView = new google.picker.DocsView(google.picker.ViewId.DOCS)
      .setMimeTypes(PICKER_MIMES)
      .setOwnedByMe(false)
      .setMode(google.picker.DocsViewMode.LIST);
    // Shared Drives — a SEPARATE view: setEnableDrives shows only shared drives and must NOT be
    // combined with setOwnedByMe. Lets a team open a diagram saved into a Shared Drive folder.
    const sharedDrivesView = new google.picker.DocsView(google.picker.ViewId.DOCS)
      .setMimeTypes(PICKER_MIMES)
      .setEnableDrives(true)
      .setMode(google.picker.DocsViewMode.LIST);
    // sharedFirst (item #11 recovery): when a privately-shared link 404'd, lead with "Shared with me" so the
    // recipient lands on the right tab - the file isn't in their own My Drive.
    const builder = new google.picker.PickerBuilder()
      .setAppId(appId)
      .setOAuthToken(token)
      .setDeveloperKey(apiKey);
    // fileId (drive review B13): the link names ONE file, so lead with a view of exactly that file
    // (DocsView.setFileIds). An organisation share is neither in "Shared with me" nor findable by search unless it
    // was made discoverable, so the recipient had nothing to pick. Older Picker builds without setFileIds fall back
    // to the views below.
    const thisFile = new google.picker.DocsView(google.picker.ViewId.DOCS);
    if (fileId && typeof thisFile.setFileIds === 'function') {
      builder.addView(thisFile.setFileIds(fileId).setMimeTypes(PICKER_MIMES).setMode(google.picker.DocsViewMode.LIST));
    }
    if (sharedFirst) { builder.addView(sharedView).addView(myView).addView(sharedDrivesView); }
    else { builder.addView(myView).addView(sharedView).addView(sharedDrivesView); }
    // Resolves once the Picker is done: cancelled, or the picked file has opened. A caller that handed off to it (the
    // Load Manager, with no tab open) re-offers New Diagram then (review R10).
    let done;
    const closed = new Promise((resolve) => { done = resolve; });
    const picker = builder
      .setTitle(title || 'Open a Diagramforce diagram from Drive')
      .setCallback((d) => {
        if (d.action === google.picker.Action.PICKED) Promise.resolve().then(() => loadPickedFile(d.docs[0], token)).finally(done);
        else if (d.action === google.picker.Action.CANCEL) done();
      })
      .build();
    picker.setVisible(true);
    await closed;
  } catch (err) {
    if (/access_denied|popup|closed|cancel/i.test(err.message)) { showToast('Google sign-in cancelled.', 'info'); return; }
    console.error('Diagramforce: Open from Drive failed:', err);
    showError('Could not open the Google Picker - see console for details.');
  }
}

function loadPickedFile(doc, token) {
  return openOnce(doc.id, () => {
    const view = cleanViewTabOf(doc.id);
    if (view != null) return promotePickedView(view, doc.id, doc.name, token);
    if (focusTabWithFile(doc.id, doc.name)) return true;
    return importDriveFileById(doc.id, doc.name, token);
  });
}

/** The open tab showing this file as an UNEDITED view (Mode C: no master of its own, nothing unsaved), or null. */
function cleanViewTabOf(fileId) {
  const id = tabWithFile(fileId);
  if (id == null) return null;
  const s = tabState(id);
  if (s.fileId || !s.sharedSource || s.sharedSource.fileId !== fileId) return null;
  const tab = (pctx.getAllTabs?.() || []).find((t) => t && t.id === id);
  return tab && !tab.dirty ? id : null;
}

/** A pick of a file that is open here only as a clean view. Picking is what grants the app the file under drive.file,
 *  so when this account can EDIT it, the view becomes the original in place: fresh content, its head as the baseline,
 *  direct edit (Mode B). Only switching to the tab (drive review C2) left that grant unused, which is how an invited
 *  editor of a PUBLIC diagram stayed on a view (B4, live 2026-10-06). A view-only pick just records canEdit. A view
 *  with unsaved edits never gets here (cleanViewTabOf): its edits fork on save, and replacing it would lose them. */
async function promotePickedView(tabId, fileId, name, token) {
  pctx.activateTab?.(tabId);
  const label = String(name || 'This diagram').replace(/\.dgf$/i, '');
  let meta = null;
  try { meta = await fileOwnership(fileId, token); } catch { meta = null; }
  const s = tabState(tabId);
  const stillView = () => activeTabId() === tabId && cleanViewTabOf(fileId) === tabId;
  if (!meta || meta.ownedByMe === true || meta.canEdit !== true || !stillView()) {
    if (meta && typeof meta.canEdit === 'boolean' && s.sharedSource?.fileId === fileId && s.sharedSource.canEdit !== meta.canEdit) {
      s.sharedSource = { ...s.sharedSource, canEdit: meta.canEdit }; persistState(tabId, s); notify();   // replace: glyph re-renders
    }
    showToast(meta && meta.canEdit === false
      ? `You can view "${label}" but not edit it - your edits go to your own copy.`
      : `"${label}" is already open - switched to its tab.`, 'info');
    return true;
  }
  // Baseline BEFORE the content, as importDriveFileById does.
  let baseHead = null;
  try { baseHead = (await remoteMeta(fileId, token)).headRevisionId || null; } catch { baseHead = null; }
  let data;
  try {
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error(await readErr(res));
    data = JSON.parse(await res.text());
  } catch (e) { showError(`Could not read "${label}" from Google Drive: ${e.message}`); return false; }
  if (!data || !data.graph || !data.type) { showError(`"${label}" isn't a Diagramforce diagram.`); return false; }
  const skipped = sanitizeForTab(data);
  const ok = await pctx.checkVersionWarning(data.av || null, data.name || label, data);
  if (!ok || !stillView() || !pctx.onReplaceActive) return false;
  pctx.onReplaceActive(data.name || label, pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode, { adoptName: true });
  keepDriveName(tabId, tabState(tabId), data.name);
  setDirectEditMaster(tabId, tabState(tabId), fileId, meta.sharedBy, baseHead, loadedHash(tabId, data));
  _pickHintDismiss?.(); _pickHintDismiss = null;   // the hint has done its job, however the pick was reached
  const held = applyLoadHold(tabId, skipped, data);
  showToast(`You can now edit "${label}" - your changes save to the original ✓`, 'success');
  skipReport('Loaded', data.name || label, skipped, data, null, { held: !!held });   // its own line: the edit-rights news above still stands
  return true;
}

/** One metadata probe for a just-opened file: ownership (own-master vs Shared File model), writer capability
 *  (prefill the Shared File write-back permission), and the head-revision baseline (cross-device guard) — all in
 *  one GET. `canEdit` is null when Drive omits `capabilities` (→ pushToSharedSource detects it lazily later).
 *  Throws a typed Error (`.status`) on failure so the caller can fall back to treating the file as a master. */
async function fileOwnership(fileId, token) {
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}?fields=ownedByMe,driveId,capabilities(canEdit,canTrash),headRevisionId,sharingUser(displayName,emailAddress),owners(displayName,emailAddress)&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw await driveError(res);
  const j = await res.json();
  const caps = j.capabilities;
  // Who shared it with you (for the tab/tooltip "shared by X"): the explicit sharingUser if present, else the owner.
  const sharedBy = j.sharingUser?.displayName || j.sharingUser?.emailAddress
    || j.owners?.[0]?.displayName || j.owners?.[0]?.emailAddress || null;
  return {
    ownedByMe: j.ownedByMe,
    // `sharingUser` is set ONLY when this file was explicitly shared WITH you (a direct invite) - NOT on your own
    // files. It's a reliable "this is a share received" signal even when Drive omits `ownedByMe` on a fresh grant.
    sharedWithMe: !!j.sharingUser,
    canEdit: caps && typeof caps.canEdit === 'boolean' ? caps.canEdit : null,
    canTrash: caps && typeof caps.canTrash === 'boolean' ? caps.canTrash : null,
    driveId: j.driveId || null,
    headRevisionId: j.headRevisionId || null,
    sharedBy,
  };
}

/** When a tab is opened FROM a shared source (view or edit), eagerly give it its own My-Drive WORKING COPY so it
 *  reads consistently everywhere: the My-Drive chip lights, and the Load list collapses the working copy + the
 *  original to ONE row (the de-dup keys off the master's `dfSharedFrom` stamp). Without this, the master is only
 *  minted lazily on the first EDIT, so a never-edited view-share stays master-less (chip off, two Load rows).
 *  Two paths, both gated on a LIVE token (never prompts):
 *   - ADOPT an owned master already stamped `dfSharedFrom === source` (a re-open of a copy this app made before).
 *     Link it only - NEVER write - so the existing copy's content is untouched (the de-dup already hides the source
 *     via that durable stamp, so this just lights the open tab's chip + avoids minting a duplicate).
 *   - else CREATE one via doSave (its create path stamps `dfSharedFrom` + sets `s.fileId`). The new file's content
 *     is exactly what was just opened (the source), so there's nothing to lose.
 *  Best-effort: on any failure the master is simply minted later by the first edit / sign-in sweep, as before.
 *  Legacy orphan copies (no stamp) are intentionally NOT name-adopted (user choice - zero mis-match risk); opening
 *  their source mints a fresh stamped master and the orphan is a one-time manual cleanup. */
/** Mode C: find the user's OWN forked working copy of a shared SOURCE - an owned master stamped
 *  `dfSharedFrom === sourceId` (the "(changed)" copy minted on the first edit of a view share). Returns the Drive
 *  file ({id,name,...}) or null. Best-effort: an unreadable listing yields null (the open just proceeds normally).
 *  listMyDiagrams manages its own (cached) token, so this never double-prompts. */
async function findForkOf(sourceId) {
  if (!sourceId) return null;
  try {
    const owned = await listMyDiagrams();
    return (owned || []).find((f) => f && f.ownedByMe !== false && f.appProperties && f.appProperties.dfSharedFrom === sourceId) || null;
  } catch { return null; }
}

/** Mode C: when about to open a fresh VIEW of a shared SOURCE, offer to open the user's EXISTING forked working copy
 *  instead (if one exists), so they don't view the original alongside their own "(changed)" fork. Returns the fork's
 *  file when the user chose it (caller should open THAT instead), else null (open the original as normal). The Load
 *  list already de-dups the in-app library, so this mainly catches the Picker / Search / public-link direct opens
 *  (incl. cross-device, where the fork lives in your Drive). Best-effort + non-blocking on any lookup failure. */
async function offerExistingFork(sourceId, sourceName) {
  const fork = await findForkOf(sourceId);
  if (!fork) return null;
  const clean = (n) => String(n || '').replace(/\.dgf$/i, '');
  const useFork = await confirmModal({
    title: 'Open your working copy?',
    message: `You already have your own copy of "${clean(sourceName)}" - "${clean(fork.name)}". Open that instead of a fresh view of the original?`,
    okLabel: 'Open my copy', cancelLabel: 'Open the original', cancelTone: 'amber',
  });
  return useFork ? fork : null;
}

async function ensureSharedWorkingCopy(id) {
  const s = tabState(id);
  if (!s || s.fileId || !s.sharedSource || !s.sharedSource.fileId) return;   // already linked, or not shared-in
  if (!tokenValid()) return;   // no token → defer to the next edit / sign-in sweep (unchanged behaviour)
  const srcId = s.sharedSource.fileId;
  try {
    // FAIL CLOSED (2026-10-05): an unreadable listing used to count as "no fork yet" and the branch below minted a
    // second working copy next to the one that exists. Defer instead - the next edit or sweep retries.
    let owned;
    try { owned = await listMyDiagrams(); } catch (e) { noteError('drive:working-copy-list', e); return; }
    const match = (owned || []).find((f) => f && f.ownedByMe !== false && f.appProperties && f.appProperties.dfSharedFrom === srcId);
    const s2 = tabState(id);
    if (!s2 || s2.fileId || !s2.sharedSource || s2.sharedSource.fileId !== srcId) return;   // state moved on while listing
    if (match) {
      // Re-home an existing stamped copy - but only SILENTLY when it holds this tab's content (drive review A1/B3,
      // 1.24.12). Linking it with `lastHash = null` let the very next save write the original + this edit over the
      // fork, dropping the edits made in it earlier (left only in revision history). Now: read the fork; same content
      // → adopt with the hash (no write); different → link but PAUSE with the Review choice, so the user decides
      // which version wins; unreadable → defer, never guess.
      const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
      const local = tab ? dataForTab(tab) : null;
      let remote = null;
      try {
        const res = await fetch(`${API}/${encodeURIComponent(match.id)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + _accessToken } });
        if (res.ok) remote = JSON.parse(await res.text());
      } catch (e) { noteError('drive:working-copy-read', e); }
      const s3 = tabState(id);
      if (!local || !remote || !remote.graph) return;   // cannot compare: leave it for the next edit / sweep
      if (!s3 || s3.fileId || !s3.sharedSource || s3.sharedSource.fileId !== srcId) return;   // moved on while reading
      s3.fileId = match.id;
      if (dataHash(local) === dataHash(remote)) { s3.headRevisionId = match.headRevisionId || null; s3.lastHash = dataHash(local); }
      else {
        // The baseline is a value no real revision has, so the save guard reads "the remote moved": every automatic
        // save pauses (navbar Review, persisted across a reload - `s.conflict` alone is runtime and did not stop a save
        // whose remote had not moved), and an explicit save opens the normal Keep mine / Keep Drive / Keep both choice.
        s3.headRevisionId = UNSEEN_HEAD; s3.lastHash = null; s3.conflict = true;
      }
      persistState(id, s3); notify();
    } else if (id === activeTabId()) {
      // Create the working copy from the just-opened content. Active-only so doSave's currentDiagramData() is correct
      // (if the user already switched tabs, the next edit / sweep mints it instead).
      await doSave(id, { interactive: false });
    }
  } catch (e) { noteError('drive:working-copy', e); /* best-effort: leave it for the next edit / sweep */ }
}

/** Mode C: mint a VIEW (Copy) share's working copy the moment it's first EDITED - INDEPENDENT of the auto-sync
 *  toggle. Editing a shared view is the user's explicit intent to diverge into their own My-Drive copy (the model),
 *  so it must NOT depend on auto-sync being on: in MANUAL Drive mode `notifyDriveChange` early-returns without ever
 *  scheduling a save, which would otherwise leave the tab renamed "(changed)" with no file behind it (the bug the
 *  live test + the adversarial review both hit). Delegates to `ensureSharedWorkingCopy` (adopt an existing stamped
 *  fork, else CREATE via a non-interactive `doSave` - which writes whenever a token is live, regardless of auto-sync).
 *  Self-gates on a live token; offline, the sign-in sweep mints it later. No-op for an editable (Collab) share
 *  (it keeps its own eager path) and for an already-forked tab. */
export async function forkSharedViewOnEdit(id) {
  const s = tabState(id);
  if (!s || s.fileId || !s.sharedSource || !s.sharedSource.fileId) return;   // already has a master / not shared-in
  if (s.sharedSource.canEdit === true) return;                               // editable share keeps its own path
  if (!s.viewEdited) { s.viewEdited = true; persistState(id, s); }           // a real edit: sweeps may now mint the copy
  await ensureSharedWorkingCopy(id);
}

/** Phase B: turn a tab into a DIRECT-EDIT shared master - `fileId` IS the foreign-but-writable shared file
 *  (Collab/received-editable or a team Shared-Drive file), the ONE source of truth. No working copy, no write-back:
 *  edits save straight to `fileId`; a private My-Drive backup mirror is minted on the first save (ensureMyDriveBackup,
 *  via the sharedInEdit guard). Clears any sharedSource - this file IS the upstream, there's no separate one to track. */
function setDirectEditMaster(id, s, fileId, sharedBy, headRev, contentHash = null) {
  s.fileId = fileId; s.imported = false;
  s.sharedInEdit = { sharedBy: sharedBy || null };
  s.sharedSource = null;
  s.headRevisionId = headRev || null;
  // With the opened content's hash, the next sweep dedupe-skips instead of PATCHing identical bytes - a no-op write that
  // moved the head and made the SHARER's poll report "a diagram you shared was edited" (audit 2026-09-23).
  s.lastHash = contentHash; s.lastSavedAt = Date.now();
  s.copies = Array.isArray(s.copies) ? s.copies : [];
  s.conflict = false;
  persistState(id, s); notify();
}

/** Read a Drive file by id + import it as the active tab, marking the tab synced to that file. Shared by
 *  the Picker (loadPickedFile) and the "Your Drive diagrams" library (openDriveDiagram). Same
 *  untrusted-source path as share/import: sanitize → checkVersionWarning → onImport.
 *  `assumeOwned` (library path) skips the ownership probe — `listMyDiagrams` only ever returns the user's OWN
 *  masters, so it's guaranteed owned. The Picker, by contrast, has "Shared with me" / "Shared Drives" views, so
 *  a foreign-owned file can be picked; it gets the Shared File model (own My Drive copy + write-back) via
 *  `importedFileRole`, exactly like a `#gd=` share link, instead of being mis-modelled as the user's master.
 *  Returns bool. */
async function importDriveFileById(fileId, fallbackName, token, { assumeOwned = false, knownCanEdit = false, driveId = null, sharedFrom = null } = {}) {
  try {
    // Baseline BEFORE the content: a save landing between the two reads then surfaces as a conflict on the next save,
    // instead of becoming a baseline for content this tab never loaded (audit 2026-09-23).
    let baseHead = null;
    try { baseHead = (await remoteMeta(fileId, token)).headRevisionId || null; } catch { baseHead = null; }
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) { showError('Could not read the file from Drive: ' + await readErr(res)); return false; }
    const data = JSON.parse(await res.text());
    if (!data.graph || !data.type) { showError(`"${fallbackName}" isn't a Diagramforce diagram.`); return false; }

    // Same untrusted-source path as the share URL + JSON import, which also say what it dropped.
    const skipped = sanitizeForTab(data);
    const ok = await pctx.checkVersionWarning(data.av || null, data.name || fallbackName, data);
    if (!ok) return false;
    if (!pctx.onImport) return false;

    // Ownership probe (Picker only — the Picker doc carries no reliable ownership flag). The library passes
    // assumeOwned, so it's skipped there. A failed probe leaves `meta` null ⇒ importedFileRole treats unknown
    // ownership as 'master' (conservative — never mis-model an owned file as shared on a transient read error).
    let meta = null;
    if (!assumeOwned) { try { meta = await fileOwnership(fileId, token); } catch { meta = null; } }
    const role = importedFileRole({ assumeOwned, ownedByMe: meta ? meta.ownedByMe : null, sharedWithMe: !!(meta && meta.sharedWithMe) });

    // Mode C: opening someone else's shared file - if the user ALREADY forked their own "(changed)" working copy of
    // it, offer to open THAT instead of a fresh view (assumeOwned: it's their master → role 'master', no recursion).
    if (role === 'shared-source') {
      const fork = await offerExistingFork(fileId, data.name || fallbackName);
      // The copy keeps its link to this original (A12: Load passed the stamp, this door did not).
      if (fork) return openForkOnce(fork, token, fork.appProperties?.dfSharedFrom || fileId);
    }

    const type = pctx.normalizeDiagramType(data.type);
    // #7: data.group ({name,icon,color}) recreate-or-rejoins the tab group this diagram was saved from (the owner's
    // group name for a file you own; harmless local group for a shared file). driveMeta=null - this fn sets the
    // Drive linkage itself below.
    pctx.onImport(data.name || fallbackName, type, data.graph, data.viewport || null, data.mappingMode, null, data.group || null);
    const aid = activeTabId();
    const s = tabState(aid);
    const held = !!applyLoadHold(aid, skipped, data);   // a thinned newer file: nothing writes this tab to Drive
    keepDriveName(aid, s, data.name);
    // The tab as loaded, hashed NOW: the edit-rights probe below may answer after an edit, and hashing the tab then made
    // that edit the "already on Drive" baseline, so it never saved (RA3).
    const openHash = loadedHash(aid, data);

    if (role === 'shared-source') {
      // Seed canEdit from the probe; if it came back null (Drive omits capabilities right after a grant), fall back
      // to the library row's KNOWN Collab status (knownCanEdit) so edit access is recognised immediately.
      const seedCanEdit = (meta && meta.canEdit != null) ? meta.canEdit : (knownCanEdit === true ? true : null);
      const sharedBy = meta ? meta.sharedBy : null;
      if (seedCanEdit === true) {
        // Phase B: a Collab/received-EDITABLE share opens as a DIRECT-EDIT master - `fileId` IS the shared file (the
        // ONE source of truth). No working copy + write-back; the private My-Drive backup mirror is minted on the
        // first save. Seed the head revision so the first save is conflict-aware (cross-device lost-update guard).
        setDirectEditMaster(aid, s, fileId, sharedBy, baseHead, openHash);
        skipReport('Opened', data.name || fallbackName, skipped, data, `Opened shared "${data.name || fallbackName}" from Drive ✓`, { held });
        return true;
      }
      // VIEW (Copy) or UNKNOWN canEdit → Mode C view: NO own master (created on the first edit). It forks to a
      // "<name> (changed)" copy only when first edited, so a never-edited view stays one clean "Shared with you" row.
      s.fileId = null; s.imported = false;
      s.sharedSource = { fileId, canEdit: seedCanEdit, lastRevisionId: baseHead || (meta ? meta.headRevisionId : null), lastPushedAt: 0, conflict: false, sharedBy };
      s.headRevisionId = null; s.lastHash = null; s.lastSavedAt = Date.now();
      s.copies = []; s.conflict = false;
      persistState(aid, s); notify();
      skipReport('Opened', data.name || fallbackName, skipped, data, `Opened shared "${data.name || fallbackName}" from Drive ✓`, { held });
      // If canEdit was UNKNOWN at open (Drive omits `capabilities` right after a Picker grant), probe ONCE more: an
      // EDITABLE result PROMOTES this view to a Phase-B direct-edit master; a view-only result just records canEdit.
      if (seedCanEdit == null) {
        canEditFile(fileId, token).then(async (ce) => {
          const s2 = tabState(aid);
          if (!s2.sharedSource || s2.sharedSource.fileId !== fileId || s2.fileId) return;   // moved on / already forked
          if (ce === true) {
            // Baseline = the revision this tab's content came from (read before it at open), not today's head.
            setDirectEditMaster(aid, s2, fileId, s2.sharedSource.sharedBy, baseHead, openHash);
          } else if (ce != null && s2.sharedSource.canEdit !== ce) {
            s2.sharedSource = { ...s2.sharedSource, canEdit: ce }; persistState(aid, s2); notify();   // replace: glyph re-renders
          }
        }).catch(() => { /* leave canEdit null; the next edit's path resolves it */ });
      }
      return true;
    }

    // Owned → this is the user's master. Mark it synced (imported:false) so edits autosave back and a later sync
    // updates it, not a duplicate. (imported:true was the legacy share flag — superseded by the Shared File model.)
    // lastHash = the file's own content: the next sweep must not write an unchanged diagram back as a no-op revision.
    s.fileId = fileId; s.imported = false; s.dirty = false; s.lastSavedAt = Date.now(); s.lastHash = openHash;
    s.copies = []; s.conflict = false;
    // Mode C: a re-opened FORK is an owned master that carries the `dfSharedFrom` stamp (threaded in from the Load
    // row's appProperties). Rebuild its sharedSource as a REFRESH-ONLY pointer to the original so "Refresh from
    // original" keeps working - the fork classifies as an OWNED file (tabShareRole's ownFileId carve-out), NOT as a
    // shared-in tab, so there's no shared glyph and no "Shared with you" row. Without the stamp, no sharedSource.
    // Never a write-back (canEdit:false), whatever `dfSharedEdit` says: a legacy '1' stamp rebuilt one with a baseline
    // this tab never loaded, and the next flush wrote the copy over the original (review 2026-10-15, A3).
    s.sharedSource = sharedFrom
      ? { fileId: sharedFrom, canEdit: false, lastRevisionId: null, lastPushedAt: 0, conflict: false }
      : null;
    // Capture whether this owned master LIVES on a team Shared Drive (its own driveId). The library path passes the
    // value through from listMyDiagrams (the probe is skipped under assumeOwned, so meta has none); a probed open
    // (Picker) gets it from meta. persistState below writes it to driveDriveId, so the Save Manager / Load Browser /
    // Close & Delete chips and the tab glyph all read "Shared Drive" instead of "My Drive" / nothing (item 5).
    s.driveId = driveId || (meta && meta.driveId) || null;
    // Baseline the head revision so a later save here is conflict-aware (cross-device lost-update guard). Reuse the
    // probe's value when we have it (Picker-owned); the library path (no probe) reads it with a small remoteMeta.
    s.headRevisionId = baseHead;
    persistState(aid, s); notify();
    skipReport('Opened', data.name || fallbackName, skipped, data, `Opened "${data.name || fallbackName}" from Drive ✓`, { held });
    return true;
  } catch (err) {
    console.error('Diagramforce: load Drive file failed:', err);
    showError('Could not load the diagram from Drive - it may be malformed.');
    return false;
  }
}

// ── Phase 1: personal "Your Drive diagrams" library (list / open / trash) ─────────
/** List the user's own Diagramforce masters — the `.dgf` files this app created in the My-Drive
 *  "Diagramforce" folder. Under `drive.file`, files.list only ever returns app-created/opened files, so
 *  this is exactly the owner's masters. Returns [{id,name,modifiedTime}] newest-first ([] if no folder). */
// Concurrent callers share ONE listing: opening Load started the link reconcile's listing and the library's at the
// same moment (drive review C11). Only an IN-FLIGHT request is shared; a finished one is never reused, so a file this
// page just created can never be missing from a later caller's view.
let _listInFlight = null;
export function listMyDiagrams() {
  if (_listInFlight) return _listInFlight;
  _listInFlight = listMyDiagramsNow().finally(() => { _listInFlight = null; });
  return _listInFlight;
}
async function listMyDiagramsNow() {
  if (!isDriveConfigured()) throw new Error('Google Drive is not configured for this origin.');
  let token = tokenValid() ? _accessToken : null;
  if (!token) token = await getToken({ prompt: '' });   // prompt:'' — re-auth without re-asking consent (item 14 bug)
  const q = encodeURIComponent(myDiagramsQuery());   // folder-less: finds the user's .dgf files wherever they landed
  // headRevisionId + ownedByMe come along so the link-reconcile (reconcileTabDriveLinks) can re-baseline an
  // ADOPTED tab without an extra GET AND filter out foreign 'shared-with-me' .dgf files (files.list under
  // drive.file returns app-OPENED files too, not only app-created ones).
  // sharingUser/owners/capabilities(canEdit) feed the Load → Drive "Shared with you" split: who shared a
  // not-owned file, and whether you can edit it (Collaborate) or only view it (a Copy share).
  // driveId is set ONLY for a file that LIVES on a team Shared Drive (My-Drive files have none). It lets the row
  // put the "Shared Drive" badge on the ACTUAL Shared-Drive file - not on the My-Drive source master that fanned
  // a copy to it (which now reads as just "My Drive"). capabilities.canDelete gates the delete control.
  // EVERY page (drive review C8): callers act on a file's ABSENCE (the fork lookup mints a working copy, the heal
  // adopts by name, the legacy un-flag converts), and page 1 alone made a file past row 1000 look absent: a
  // duplicate. A listing too large to finish throws, which every caller already treats as "do nothing".
  const fields = 'nextPageToken,files(id,name,modifiedTime,appProperties,headRevisionId,ownedByMe,driveId,capabilities(canEdit,canDelete),sharingUser(displayName,emailAddress),owners(displayName,emailAddress))';
  const files = [];
  let pageToken = null;
  for (let page = 0; page < LIST_MAX_PAGES; page++) {
    const res = await fetch(`${API}?q=${q}&fields=${encodeURIComponent(fields)}&orderBy=modifiedTime desc&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error(await readErr(res));
    const j = await res.json();
    files.push(...(j.files || []));
    pageToken = j.nextPageToken || null;
    if (!pageToken) return files;
  }
  throw new Error(`More than ${LIST_MAX_PAGES * 1000} Diagramforce files - too many to list in one go.`);
}
const LIST_MAX_PAGES = 20;

/** Open one of the Drive-library rows as a new active tab. `ownedByMe` comes from `listMyDiagrams` (which returns
 *  files shared TO you too, not just your masters). For an OWNED row we `assumeOwned` (skip the ownership probe -
 *  it's guaranteed yours). For a NOT-owned row (`ownedByMe === false`) we MUST probe, so `importedFileRole` returns
 *  'shared-source' and the file gets the Shared File model (own My Drive copy + write-back) instead of being
 *  mis-modelled as your master - which previously let Close & Delete TRASH a file you don't own (data loss on a
 *  Shared Drive where you're a writer). */
export function openDriveDiagram(fileId, name, ownedByMe = true, opts = {}) {
  return openOnce(fileId, () => openDriveDiagramNow(fileId, name, ownedByMe, opts));
}
async function openDriveDiagramNow(fileId, name, ownedByMe, { knownCanEdit = false, driveId = null, sharedFrom = null } = {}) {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return false; }
  if (focusTabWithFile(fileId, name)) return true;
  let token = tokenValid() ? _accessToken : null;
  if (!token) {
    try { token = await getToken({ prompt: '' }); }
    catch (e) { if (!/access_denied|popup|closed|cancel/i.test(e.message)) showError(e.message); return false; }
  }
  // knownCanEdit = the Drive library row's KNOWN Collab status (its "Collab" pill). Passed through so the shared
  // tab's glyph/chip reflect edit access immediately even when the fresh probe returns canEdit=null (#3).
  // driveId = the row's KNOWN Shared-Drive id (set only when the file LIVES on a team Shared Drive). The owned-master
  // open path skips the ownership probe (assumeOwned), so meta has no driveId - we thread the list's value through so
  // the tab records it (s.driveId) and every local-state surface reads "Shared Drive" + a tab glyph (item 5).
  // sharedFrom = the row's `appProperties.dfSharedFrom` stamp (Mode C). For an OWNED FORK this rebuilds the
  // refresh-only sharedSource so "Refresh from original" survives a close+re-open; otherwise null.
  return importDriveFileById(fileId, name || 'Diagram', token, { assumeOwned: ownedByMe !== false, knownCanEdit, driveId, sharedFrom });
}

/**
 * Clone a file shared TO the user into a NEW file in their OWN My Drive (the "Make a copy" action on a shared
 * row, item 2). Reads the source content, creates an owned copy named "<name> (copy)" in the Diagramforce
 * folder, and opens it as a new owned tab (no sharedSource — a standalone copy the user owns and can edit).
 * Works even on a VIEW-only share (it copies the content, not via Drive's copy endpoint). Returns true on success.
 */
export async function cloneSharedToMyDrive(sourceFileId, sourceName) {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return false; }
  let token = tokenValid() ? _accessToken : null;
  if (!token) {
    try { token = await getToken({ prompt: '' }); }
    catch (e) { if (!/access_denied|popup|closed|cancel/i.test(e.message)) showError(e.message); return false; }
  }
  try {
    const res = await fetch(`${API}/${encodeURIComponent(sourceFileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) { showError('Could not read the shared file from Drive: ' + await readErr(res)); return false; }
    const data = JSON.parse(await res.text());
    if (!data.graph || !data.type) { showError(`"${sourceName}" isn't a Diagramforce diagram.`); return false; }
    const skipped = sanitizeForTab(data);
    const ok = await pctx.checkVersionWarning(data.av || null, data.name || sourceName, data);
    if (!ok) return false;
    if (!pctx.onImport) return false;
    // The copy would be this build's thinned read of a newer release's file: a "copy" missing its parts (B2 follow-up).
    const hold = newerHoldVersion(skipped, data.type, data.av);
    if (hold) { heldWriteRefusal('Make a copy', data.name || sourceName, hold); return false; }

    // Create the owned copy first (so the new tab can be linked to it immediately), then open it.
    const baseName = (data.name || sourceName || 'Diagram').replace(/\.dgf$/i, '');
    data.name = `${baseName} (copy)`;
    const created = await createInMyFolder(data, null, token);
    if (!created || !created.id) { showError('Could not create the copy in your Drive.'); return false; }

    const type = pctx.normalizeDiagramType(data.type);
    pctx.onImport(data.name, type, data.graph, data.viewport || null, data.mappingMode);
    const aid = activeTabId();
    const s = tabState(aid);
    keepDriveName(aid, s, data.name);
    // lastHash: the new file holds exactly this content, so the next sweep has nothing to write (A1: null wrote it again).
    s.fileId = created.id; s.imported = false; s.dirty = false; s.lastSavedAt = Date.now(); s.lastHash = loadedHash(aid, data);
    s.copies = []; s.conflict = false;
    // A clone is YOUR My Drive copy, but it KEEPS a refresh-only link to the original (item 5): the "Shared File"
    // chip marks where it came from, and the upstream sweep can offer Refresh when the original changes. canEdit is
    // false (a clone is a fork - it never writes back to someone else's file). A null baseline is recorded silently
    // on the first upstream check, so only a SUBSEQUENT change to the original flags a refresh.
    s.sharedSource = { fileId: sourceFileId, canEdit: false, lastRevisionId: null, lastPushedAt: 0, conflict: false };
    s.headRevisionId = created.headRevisionId || null;
    s.modifiedTime = created.modifiedTime || null;   // baseline BOTH divergence fields, like doSave (review fix)
    persistState(aid, s); notify();
    skipReport('Cloned', baseName, skipped, data, `Cloned "${baseName}" to your Drive ✓`);
    return true;
  } catch (err) {
    console.error('Diagramforce: clone shared file failed:', err);
    showError('Could not clone the shared file - it may be malformed or inaccessible.');
    return false;
  }
}

/** Move a diagram's Drive file to the user's Drive TRASH (recoverable ~30 days — NOT a hard delete).
 *  Unlinks any open tab pointing at it (drops to local-only). Returns true on success. */
/** Best-effort: find the user's private My-Drive backup mirror of `masterFileId` (the kind:'mydrive-backup' copy
 *  stamped appProperties.dfBackupOf) when no open tab carries it - so deleting a CLOSED / Load-list shared row still
 *  removes the backup, not just the link. Returns the backup file id or null. */
async function findBackupFileId(masterFileId, token) {
  if (!token || !masterFileId) return null;
  const q = encodeURIComponent(`appProperties has { key='dfBackupOf' and value='${masterFileId}' } and trashed = false`);
  const res = await fetch(`${API}?q=${q}&fields=files(id)&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) return null;
  const data = await res.json();
  return (data.files && data.files[0] && data.files[0].id) || null;
}

/** Rename the tab's OWNED Drive master when the TAB is renamed, so Drive stays in step with the app (CR: a
 *  cloned "X (clone)" file kept its old name after the tab became "Y"). Metadata-only `files.update({name})` -
 *  content, revisions and sharing are untouched. Deliberately narrow + silent:
 *  - token-gated (no popup): signed out, or a transient failure, marks the rename pending (`s.pendingRename`,
 *    persisted) and the next sweep with a token renames the file to the tab's name then. It used to be dropped: a
 *    rename during an hourly token lapse left Drive and Load > Google Drive on the old name for good, and content
 *    saves never send a name (review 2026-10-15, A13).
 *  - OWN masters only: a direct-edit shared master (s.sharedInEdit) is someone ELSE'S file - renaming it would
 *    rename it for its owner. Every other s.fileId in the model is user-owned (created by doSave / adopted via
 *    the owned import branch); if that invariant ever breaks, Drive 403s and we swallow it (fire-and-forget). */
export async function renameDriveMaster(tabId, newTabName) {
  if (!isDriveConfigured()) return false;
  const s = driveByTab.get(tabId);
  // The user named the tab, so its saves carry that name from now on, not the one the file had (RA2).
  if (s && s.driveName) { s.driveName = null; persistState(tabId, s); }
  if (!s || !s.fileId || s.sharedInEdit) return false;
  const pending = (on) => { if (!!s.pendingRename !== on) { s.pendingRename = on; persistState(tabId, s); } };
  if (!tokenValid()) { pending(true); return false; }
  try {
    const res = await fetch(`${API}/${encodeURIComponent(s.fileId)}?supportsAllDrives=true`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + _accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: driveFileName(newTabName) }),
    });
    // The private My-Drive backup mirror follows the rename too (else it keeps "[Backup] <old name>.dgf"
    // while the master reads the new name - the pairing goes invisible in Drive). Best-effort.
    const bk = (s.copies || []).find((c) => c && c.kind === 'mydrive-backup' && c.fileId);
    if (bk) {
      fetch(`${API}/${encodeURIComponent(bk.fileId)}?supportsAllDrives=true`, {
        method: 'PATCH', headers: { Authorization: 'Bearer ' + _accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: driveBackupFileName(newTabName) }),
      }).catch(() => { /* the reconcile prefix-heal doesn't cover base-name drift; next rename retries */ });
    }
    // Retried only when it may pass later (sign-in, a rate limit, Drive down). A 403 or 404 would fail every sweep.
    pending(!res.ok && (res.status === 401 || res.status === 429 || res.status >= 500));
    return res.ok;
  } catch { pending(true); return false; }   // offline
}

/** Delete a diagram from Drive. Resolves to what actually happened, and callers report only that:
 *  'trashed' (the master is in Drive's trash), 'unlinked' (someone else's file: it stays, only your backup mirror and
 *  your link went) or 'failed' (nothing was changed; the reason was shown). Never throws. */
export async function deleteDiagramFromDrive(fileId) {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return 'failed'; }
  let token = tokenValid() ? _accessToken : null;
  if (!token) {
    try { token = await getToken({ prompt: '' }); }
    catch (e) { if (!/access_denied|popup|closed|cancel/i.test(e.message)) showError(e.message); return 'failed'; }
  }
  try {
    // Phase B (B1b-2): this fileId can be a file the user does NOT own - a Collab/received-editable share they edit
    // DIRECTLY (s.sharedInEdit), or a team Shared-Drive file. NEVER trash that (unrecoverable for its owner); remove
    // only the user's private My-Drive backup mirror + the local tab link. sharedMasterDeleteDecision gates the
    // master-trash on DEFINITE ownership (a null/failed probe FAILS CLOSED). The 403 path stays as the backstop for
    // an owned-but-undeletable file (e.g. a Shared-Drive writer who isn't a content manager).
    let isSharedInEdit = false, backupFileId = null;
    for (const [, s] of driveByTab) if (s && s.fileId === fileId) {
      if (s.sharedInEdit) isSharedInEdit = true;
      const bk = (s.copies || []).find((c) => c && c.kind === 'mydrive-backup');
      if (bk && bk.fileId) backupFileId = bk.fileId;
    }
    // No open tab carried the backup (deleting a CLOSED / Load-list row) → find the mirror on Drive by its stamp.
    if (!backupFileId) { try { backupFileId = await findBackupFileId(fileId, token); } catch { backupFileId = null; } }

    // A failed probe (a 404 included) changes nothing: a master deleted in Drive is re-created by the next sweep's heal,
    // which moves the tab's link, and a retry then trashes the right file.
    let probe = null;
    try { probe = await fileOwnership(fileId, token); } catch { probe = null; }
    const decision = sharedMasterDeleteDecision({ ownedByMe: probe ? probe.ownedByMe : null, isSharedInEdit, hasBackup: !!backupFileId,
      sharedWithMe: !!(probe && probe.sharedWithMe), driveId: probe && probe.driveId, canTrash: probe ? probe.canTrash : null });
    if (decision.outcome === 'failed') {
      showError(probe && probe.driveId
        ? "You can't delete this one - it lives on a team Shared Drive, and only a manager of that drive can remove it. Nothing was changed."
        : "Couldn't confirm in Google Drive that this file is yours, so nothing was deleted. Try again in a moment.");
      return 'failed';
    }

    // 1) Always remove YOUR private backup mirror first (your own My-Drive file → a plain trash).
    if (decision.trashBackup && backupFileId) {
      try {
        await fetch(`${API}/${encodeURIComponent(backupFileId)}?supportsAllDrives=true`, {
          method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
        });
      } catch (e) { console.warn('Diagramforce: backup mirror trash failed', e); }
    }

    // 2) Trash the master ONLY when definitely owned. A foreign master stays in Drive for its owner.
    if (!decision.trashMaster) {
      for (const [id, s] of driveByTab) if (s.fileId === fileId) clearTabDriveState(id);
      notify();
      showToast(`This diagram belongs to someone else, so it stays in their Google Drive.${backupFileId ? ' Your My Drive backup of it was moved to trash.' : ''}`, 'info');
      return 'unlinked';
    }
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
    });
    if (!res.ok) {
      // A 403 here means the file is on a Shared Drive (you're a writer, not a content manager) - you genuinely
      // can't trash it. Say so clearly instead of leaking the raw "403 ... insufficient permissions".
      if (res.status === 403) {
        showError("You can't delete this one - it lives on a team Shared Drive (or is owned by someone else), so only a Drive manager can remove it.");
        return 'failed';
      }
      showError('Could not delete from Google Drive: ' + await readErr(res));
      return 'failed';
    }
    for (const [id, s] of driveByTab) if (s.fileId === fileId) clearTabDriveState(id);   // unlink open tabs
    notify();
    return 'trashed';
  } catch (err) {
    console.error('Diagramforce: delete from Drive failed:', err);
    showError('Could not delete from Google Drive - see console for details.');
    return 'failed';
  }
}

/** The tab's master is about to be, or now is, a DIFFERENT file in your own My Drive (Keep both, a dead-link heal):
 *  drop what described the OLD file - its Shared Drive, its direct-edit share, its invites and its My-Drive backup
 *  mirror (`keepCopies:false` also drops the fan-out copies, which keep following the old master). Kept, the glyph
 *  claimed a shared file, delete and rename skipped the new file, the next fan-out overwrote the old file's backup
 *  with this content, and a My-Drive master kept being backed up (drive review A6/B7/C6). */
function detachFromOldMaster(s, { keepCopies = true } = {}) {
  s.sharedInEdit = null; s.driveId = null; s.outgoingGrants = 0;
  s.copies = keepCopies ? (s.copies || []).filter((c) => c && c.kind !== 'mydrive-backup') : [];
}

/** Reset a tab's runtime + persisted Drive link (after its file is trashed) → the tab is now local-only. */
function clearTabDriveState(tabId) {
  const s = driveByTab.get(tabId);
  if (!s) return;
  s.fileId = null; s.imported = false; s.dirty = false; s.lastSavedAt = 0; s.lastHash = null;
  s.folderId = null; s.driveId = null; s.folderName = null; s.sharedSource = null; s.sharedInEdit = null;
  s.headRevisionId = null; s.modifiedTime = null; s.conflict = false; s.copies = [];
  s.outgoingGrants = 0;   // the invites were on the old file: an unlinked tab kept its "shared out" glyph (B14)
  s.lastError = null;
  // The navbar reads these before the link: kept, Disconnect left a red "Sign in" or an amber Refresh up (A6).
  s.needsSignin = false; s.upstreamChanged = false; s.upstreamAuthor = null; s.viewEdited = false;
  s.pendingRename = false; s.driveName = null;
  persistState(tabId, s);
}

// ── Shared Drive: publish a COPY (per-tab) ───────────────────────────────────────
/** Bulk "Sync to Shared Drive": pick ONE Shared-Drive folder, then publish a COPY of each given tab into
 *  it (ensuring each has a My-Drive master first) and register the copies as fan-out targets. Signs in
 *  once; skips empty tabs. Resolves with the count published (0 on cancel). */
export function publishTabsToSharedDrive(ids) {
  if (!isDriveConfigured()) { showError('Google Drive is not configured for this origin.'); return Promise.resolve(0); }
  if (pickerBlockedInSlot()) { pickerUnavailableInSlot(); return Promise.resolve(0); }
  const list = Array.isArray(ids) ? ids : [];
  if (!list.length) return Promise.resolve(0);
  return new Promise((resolve) => {
    (async () => {
      let token = tokenValid() ? _accessToken : null;
      if (!token) {
        try { token = await getToken({ prompt: '' }); }
        catch (e) { if (!/access_denied|popup|closed|cancel/i.test(e.message)) showError(e.message); resolve(0); return; }
      }
      try {
        const { apiKey, clientId } = googleConfig();
        await loadScript(GAPI_SRC);
        await new Promise((res, rej) => gapi.load('picker', { callback: res, onerror: rej }));
        const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS)
          .setEnableDrives(true).setSelectFolderEnabled(true).setMode(google.picker.DocsViewMode.LIST);
        const picker = new google.picker.PickerBuilder()
          .setAppId(clientId.split('-')[0]).setOAuthToken(token).setDeveloperKey(apiKey).addView(view)
          .setTitle('Choose a Shared Drive folder to publish copies into')
          .setCallback(async (d) => {
            if (d.action === google.picker.Action.CANCEL) { resolve(0); return; }
            if (d.action !== google.picker.Action.PICKED) return;
            const f = d.docs[0];
            let driveId = f.driveId || null;
            try {
              const r = await fetch(`${API}/${encodeURIComponent(f.id)}?supportsAllDrives=true&fields=driveId,capabilities(canAddChildren)`, { headers: { Authorization: 'Bearer ' + token } });
              if (r.ok) { const m = await r.json(); if (m.driveId) driveId = m.driveId; if (m.capabilities && m.capabilities.canAddChildren === false) { showError(`You need Contributor access or higher on "${f.name}" to publish there.`); resolve(0); return; } }
            } catch (e) { noteError('drive:shared-drive-probe', e); /* soft: let the writes surface any real error */ }
            const byId = new Map((pctx.getAllTabs ? pctx.getAllTabs() : []).map((t) => [t.id, t]));
            let n = 0;
            let heldTabs = 0;
            for (const id of list) {
              const tab = byId.get(id); if (!tab) continue;
              const data = dataForTab(tab);
              if (!data.graph || !(data.graph.cells && data.graph.cells.length)) continue;   // skip empty
              const s = tabState(id);
              if (s.holdVersion) { heldTabs++; continue; }   // a thinned graph is not published (B2 follow-up)
              try {
                // `dataHash` — the SAME basis doSave dedupes on. The old `hashStr(JSON.stringify(data))` hashed the
                // whole payload (viewport included), so the baseline it wrote never matched doSave's {graph,name,type,
                // mappingMode} hash and the next save always re-wrote the master for nothing.
                if (!s.fileId) { const m = await createInMyFolder(data, null, token); s.fileId = m.id; s.headRevisionId = m.headRevisionId || null; s.lastSavedAt = Date.now(); s.lastHash = dataHash(data); }
                // dfCopyOf marks this as a PUBLISHED COPY of the master, never a master itself — so the name-match
                // adopt in reconcileTabDriveLinks skips it even after this tab is closed (it shares the master's name).
                const meta = await writeFile(null, data, { folderId: f.id, appProperties: { dfCopyOf: s.fileId } }, token);
                s.copies = upsertCopy(s.copies, { fileId: meta.id, driveId, folderId: f.id, label: f.name || 'Shared Drive', kind: 'shared-drive', lastRevisionId: meta.headRevisionId || null, lastPushedAt: Date.now(), verifiedAt: Date.now(), conflict: false });
                persistState(id, s); n++;
              } catch (e) { noteError('drive:publish-copy', e); /* skip this one, keep going */ }
            }
            notify();
            const heldNote = heldTabs ? ` ${heldTabs} not published: ${heldTabs === 1 ? 'it is' : 'they are'} missing parts made with a newer version of Diagramforce.` : '';
            if (n) showToast(`Published ${n} cop${n === 1 ? 'y' : 'ies'} to "${f.name}" ✓${heldNote}`, heldTabs ? 'warning' : 'success');
            else if (heldTabs) showError(`Nothing published.${heldNote}`);
            else showError('Could not publish any copies to that folder.');
            resolve(n);
          })
          .build();
        picker.setVisible(true);
      } catch (err) {
        console.error('Diagramforce: publish to Shared Drive failed:', err);
        showError('Could not open the folder picker - see console for details.');
        resolve(0);
      }
    })();
  });
}

// ── Drive share-link helpers (all wired internally: getDriveShareUrl/shareAnyone back the Share
//    Manager scoped/editable flows; fetchPublicGraph backs loadDriveRef/openGroupFromLink) ───────
/** Short, stable, live share link: appUrl#gd=<fileId>. (Module-internal — backs the scoped/editable share flows.) */
function getDriveShareUrl(fileId) {
  return `${location.origin}${location.pathname}#gd=${encodeURIComponent(fileId)}`;
}
/** Share an app-created file as "anyone with the link can view" (validated in Phase 0). */
export async function shareAnyone(fileId, token = null) {
  token = token || await getToken();   // reuse the caller's token when given (avoids a redundant account picker)
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}/permissions?fields=id&supportsAllDrives=true`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
  if (!res.ok) throw new Error('share failed: ' + await readErr(res));
  return true;
}
/**
 * Zero-sign-in anonymous read of a public file (Phase 3 recipient path). Validated to
 * ≥3 MB, logged-out, no redirect — but the inline-vs-redirect threshold is UNDOCUMENTED,
 * so callers MUST treat a throw as "fall back to sign-in+Picker or the inline URL".
 */
export async function fetchPublicGraph(fileId) {
  const { apiKey } = googleConfig();
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(apiKey)}`);
  if (!res.ok) throw new Error('public read failed: ' + res.status);
  return JSON.parse(await res.text());
}

// The signed-in user's email — to auto-derive the Workspace domain for "Organisation" sharing, so the UI doesn't have
// to ask for it. checkAccount takes it from the Drive account's `about`; only without one is it fetched (once) through
// the separate `email` scope.
let _userEmail = null;
let _emailAccount = null;   // the Drive account (permissionId) checkAccount last saw: the cached email is that account's
/** Disconnect, or a token for another account. Kept, the next Organisation share went to the previous account's
 *  company (review round 2, S1-6). */
function forgetUserEmail() { _userEmail = null; _userName = ''; _emailTokenClient = null; }
let _userName = '';
/** The connected Drive account's display name, or '' (not signed in, or not checked yet). Synchronous: a comment's
 *  author is read at the click that adds it, and waiting on the network there would stall the canvas. */
export function getDriveUserName() { return isDriveConnected() ? _userName : ''; }
async function getUserEmail() {
  await _accountCheck;   // a share right after an account switch waits for the new account's address
  if (_userEmail) return _userEmail;
  const token = await getEmailToken();   // separate `email` consent — only reached via org sharing
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw new Error('Could not read your Google account (needed to scope to your organisation).');
  _userEmail = (await res.json()).email || '';
  return _userEmail;
}

/** Create a sharing permission (domain / user) on an app-created file. `anyone` uses shareAnyone. */
async function createPermission(fileId, body, params = {}) {
  const token = await getToken();
  const qs = new URLSearchParams({ fields: 'id', supportsAllDrives: 'true', ...params }).toString();
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}/permissions?${qs}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('share failed: ' + await readErr(res));
  return (await res.json()).id;
}

/**
 * Share the ACTIVE diagram via Drive at a chosen scope; returns the short live `#gd=` URL. Backs the
 * Share Manager. scope: 'anyone' (public, no sign-in to view) | 'domain' (everyone in a Google
 * Workspace domain) | 'user' (specific emails — they sign in to open).
 * NOTE: only 'anyone' is Phase-0-validated under the `drive.file` scope. 'domain' / 'user' permission
 * creation is *expected* to work on app-created files but isn't confirmed live yet — a failure is
 * thrown for the UI to surface (graceful, never a crash).
 */
// A tab that edits someone else's file directly (Mode B, s.sharedInEdit) has THEIR file as s.fileId. Sharing from it
// granted access to the owner's file in the user's name (Google emails the invite), and the roster listed the
// owner's collaborators, the user included, each with Revoke (drive review B6). Only the owner shares that file.
const OWNER_ONLY_SHARE = 'Only the owner can share this file. Ask them to share it, or send the diagram link above (a copy of what you see).';

export async function shareActiveScoped({ scope = 'anyone', domain = '', emails = [] } = {}) {
  if (!isDriveConfigured()) throw new Error('Google Drive is not configured for this origin.');
  const id = activeTabId();
  const s = tabState(id);
  if (s.sharedInEdit) throw new Error(OWNER_ONLY_SHARE);
  if (!s.fileId) await doSave(id, { interactive: true });   // create the file (signs in if needed)
  if (!s.fileId && s.holdVersion) throw new Error(heldSyncText(holdFacts(s)));   // kept held at the Save anyway question
  if (!s.fileId) throw new Error('Sign-in or save did not complete.');
  const fileId = s.fileId;
  if (scope === 'domain') {
    let dom = domain;
    if (!dom) {                                   // auto-scope to the signed-in user's Workspace domain
      const email = await getUserEmail();
      dom = (email.split('@')[1] || '').toLowerCase();
      if (!dom || ['gmail.com', 'googlemail.com'].includes(dom)) {
        throw new Error('Organisation sharing needs a Google Workspace account (a personal Gmail has no organisation).');
      }
    }
    await createPermission(fileId, { role: 'reader', type: 'domain', domain: dom });
  } else if (scope === 'user') {
    const list = (emails || []).map((e) => String(e).trim()).filter(Boolean);
    if (!list.length) throw new Error('Enter at least one email address.');
    for (const email of list) {
      await createPermission(fileId, { role: 'reader', type: 'user', emailAddress: email }, { sendNotificationEmail: 'true' });
    }
  } else {
    await shareAnyone(fileId);
  }
  return getDriveShareUrl(fileId);
}

/**
 * EDITABLE share: publish a COPY of the active diagram and grant the recipient(s) WRITE access, so they
 * edit their own copy and never touch the owner's master. The copy is registered as a fan-out target
 * ("push but never clobber"): the owner's later saves update it unless the recipient changed it first.
 * scope: 'anyone' (anyone with the link can edit) | 'user' (specific emails) | 'domain' (everyone in a
 * Google Workspace organisation can edit the shared copy). Returns `#gd=<copyId>`.
 */
export async function shareActiveEditable({ scope = 'user', emails = [], domain = '' } = {}) {
  if (!isDriveConfigured()) throw new Error('Google Drive is not configured for this origin.');
  const id = activeTabId();
  const s = tabState(id);
  if (s.sharedInEdit) throw new Error(OWNER_ONLY_SHARE);
  if (!s.fileId) await doSave(id, { interactive: true });   // ensure the master exists (signs in if needed)
  // The copy below is this tab's graph: a held tab would hand the recipient the thinned diagram (B2 follow-up).
  if (s.holdVersion) throw new Error(heldSyncText(holdFacts(s)));
  if (!s.fileId) throw new Error('Sign-in or save did not complete.');
  const token = tokenValid() ? _accessToken : await getToken();
  const list = (emails || []).map((e) => String(e).trim()).filter(Boolean);
  if (scope === 'user' && !list.length) throw new Error('Enter at least one email address.');
  // Organisation (Collaborate): resolve + validate the Workspace domain BEFORE creating the copy, so a
  // personal-Gmail user gets a clean error instead of an orphaned, ungrantable copy left in their Drive.
  let dom = '';
  if (scope === 'domain') {
    dom = domain;
    if (!dom) { const email = await getUserEmail(); dom = (email.split('@')[1] || '').toLowerCase(); }
    if (!dom || ['gmail.com', 'googlemail.com'].includes(dom)) {
      throw new Error('Organisation sharing needs a Google Workspace account (a personal Gmail has no organisation).');
    }
  }
  // The recipient-editable copy is stamped dfEditShareOf:<master id> so the Load library HIDES it (like a backup) -
  // it's not a diagram the sharer works on directly; its surface is the Share Manager + the Review flow. Without the
  // stamp it read as a phantom second owned diagram in "Your Google Drive" (screen 3).
  const meta = await createInMyFolder(currentDiagramData(), { appProperties: { dfEditShareOf: s.fileId } }, token);
  const copyId = meta.id;
  try {
    if (scope === 'user') {
      for (const email of list) await createPermission(copyId, { role: 'writer', type: 'user', emailAddress: email }, { sendNotificationEmail: 'true' });
    } else if (scope === 'domain') {
      await createPermission(copyId, { role: 'writer', type: 'domain', domain: dom });
    } else {
      await createPermission(copyId, { role: 'writer', type: 'anyone' });
    }
  } catch (e) {
    // Roll the orphan copy into the trash so a failed grant doesn't litter Drive, then resurface the error.
    // Best-effort: if the cleanup ALSO fails, the (unshared, unregistered) copy is left in the user's own
    // My-Drive Diagramforce folder — harmless + deletable from Drive directly, but log its id so the leak
    // is diagnosable rather than fully silent.
    try {
      const t = await fetch(`${API}/${encodeURIComponent(copyId)}?supportsAllDrives=true`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
      if (!t.ok) console.warn(`Diagramforce: could not trash the orphaned share copy ${copyId} (${t.status}); delete it from Google Drive if it lingers.`);
    } catch (cleanupErr) {
      console.warn(`Diagramforce: could not trash the orphaned share copy ${copyId}:`, cleanupErr);
    }
    throw e;
  }
  s.copies = upsertCopy(s.copies, {
    fileId: copyId, driveId: null, folderId: null, kind: 'edit-share',
    label: scope === 'user' ? list.join(', ') : scope === 'domain' ? `Everyone at ${dom}` : 'Anyone with the link',
    lastRevisionId: meta.headRevisionId || null, lastPushedAt: Date.now(), verifiedAt: Date.now(), conflict: false,
  });
  persistState(id, s); notify();
  return getDriveShareUrl(copyId);
}

/**
 * Stop sharing one of the active diagram's shared copies (item 4). Revokes access by TRASHING the shared
 * copy file on Drive (an edit-share copy lives in the user's own My Drive, so trashing it removes the
 * recipients' access; it stays recoverable in Drive trash for 30 days). The user's own master is never touched.
 *
 * THROWS when the trash genuinely fails (e.g. 403 — a Shared-Drive copy the user can't trash) so the caller
 * surfaces it and the copy STAYS in the list (the share is still live — unlinking would lie). A 404 means the
 * file is already gone, so that counts as removed and unlinks cleanly. Only on a real removal does it unlink
 * locally + clear any (defensive) orphan sharedSource pointing at the same id. Returns true on removal.
 */
export async function removeShare(fileId) {
  const id = activeTabId();
  const s = tabState(id);
  if (!(s.copies || []).some((c) => c && c.fileId === fileId)) return false;
  let token = tokenValid() ? _accessToken : null;
  if (!token) token = await getToken();   // let a sign-in failure reject to the caller (don't fake success)
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok && res.status !== 404) throw new Error('Could not stop sharing: ' + await readErr(res));
  // Removed (trashed, or already gone) → unlink. Guard the should-never-happen overlap where the same id is
  // also the upstream sharedSource, so a fan-out never tries to write to the now-trashed file.
  s.copies = removeCopy(s.copies, fileId);
  if (s.sharedSource && s.sharedSource.fileId === fileId) s.sharedSource = null;
  persistState(id, s); notify();
  return true;
}

/** The active tab's shared copies (edit-share + Shared-Drive), for the Share Manager list. */
export function activeShareCopies() {
  const s = driveByTab.get(activeTabId());
  return (s?.copies || []).map((c) => ({
    fileId: c.fileId, label: c.label || c.folderName || 'Copy', kind: c.kind || 'edit-share',
    conflict: !!c.conflict, writeBlocked: !!c.writeBlocked, shareUrl: getDriveShareUrl(c.fileId),
  }));
}

/**
 * deferred-#6: the VIEW / Copy invites granted DIRECTLY on the active diagram's OWN master (reader/writer
 * permissions, no separate copy file). Read LIVE from Drive so the list is authoritative — no local grant
 * tracking to drift from the real "who has access". The owner's own permission is excluded. Each:
 * { permissionId, recipient, role, scope }. Returns [] when this tab has no own master. (Editable COPIES are a
 * SEPARATE concern - they live on copy files and are listed via activeShareCopies.)
 */
export async function listActiveShareGrants() {
  const s = driveByTab.get(activeTabId());
  if (!s || !s.fileId || s.sharedInEdit) return [];   // the owner's roster is not yours to manage (B6)
  let token = tokenValid() ? _accessToken : null;
  if (!token) token = await getToken({ prompt: '' });
  // permissionDetails(inherited): on a team Shared Drive each member surfaces as a per-file permission with
  // permissionDetails[].inherited === true (access comes from Drive/folder membership, not a direct invite). The
  // Share Manager uses it to bucket members into the "Shared Drive" section (read-only) vs direct invites into
  // Edit/View. For a My-Drive file permissionDetails is absent, so every grant reads as a direct (non-inherited) one.
  const res = await fetch(`${API}/${encodeURIComponent(s.fileId)}/permissions?fields=permissions(id,type,role,emailAddress,domain,displayName,permissionDetails(inherited))&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw new Error(await readErr(res));
  const grants = ((await res.json()).permissions || [])
    .filter((p) => p.role !== 'owner')   // never the owner's own access
    .map((p) => ({
      permissionId: p.id,
      role: p.role,                       // 'reader' (a View/Copy invite) | 'writer' | 'commenter'
      scope: p.type,                      // 'user' | 'domain' | 'anyone'
      inherited: Array.isArray(p.permissionDetails) && p.permissionDetails.some((d) => d && d.inherited),
      recipient: p.type === 'anyone' ? 'Anyone with the link'
        : p.type === 'domain' ? `Everyone at ${p.domain || 'your organisation'}`
          : (p.emailAddress || p.displayName || 'a person'),
    }));
  // Persist the count of DIRECT outgoing grants (people/links you invited on this master - NOT inherited Shared-Drive
  // members) so the TAB GLYPH can show "shared out" for a view/edit invite too, not only for editable copies. The tab
  // glyph reads local state synchronously, so it needs this mirrored; this live fetch is the authoritative reconcile
  // (every share / revoke in the Share Manager re-runs it). A Shared-Drive file's members are inherited → 0 here, so
  // its glyph still comes from driveDriveId.
  const cur = driveByTab.get(activeTabId());
  if (cur && cur.fileId === s.fileId) {
    const directOut = grants.filter((g) => !g.inherited).length;
    if ((cur.outgoingGrants || 0) !== directOut) { cur.outgoingGrants = directOut; persistState(activeTabId(), cur); }
  }
  return grants;
}

/**
 * deferred-#6: revoke ONE grant on the active diagram's OWN master via permissions.delete. The master FILE is
 * never touched - only that recipient's access - and it's fully reversible (re-share any time). A 404 (already
 * gone) counts as removed. Returns true on removal; throws on a real failure so the caller keeps the row.
 */
export async function removeGrant(permissionId) {
  const s = driveByTab.get(activeTabId());
  if (!s || !s.fileId || !permissionId || s.sharedInEdit) return false;   // never on the owner's file (B6)
  let token = tokenValid() ? _accessToken : null;
  if (!token) token = await getToken();
  const res = await fetch(`${API}/${encodeURIComponent(s.fileId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + token },
  });
  if (!res.ok && res.status !== 404) throw new Error('Could not revoke access: ' + await readErr(res));
  return true;
}

/** The Google Drive WEB url for a file (its viewer, where the native Share / "who has access" dialog
 *  lives) — distinct from getDriveShareUrl, which is the app's own `#gd=` open-in-Diagramforce link. */
export function getDriveManageUrl(fileId) {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
}

/**
 * A plain summary of the ACTIVE diagram's sharing status, for the Share Manager "Sharing" block (R8).
 * Pure read of what the app itself tracks — the copies the user shared out and the file they opened
 * from someone — plus Drive web links to manage the authoritative "who has access" in Google Drive.
 * Returns: { role, copies[], source|null, manageUrl|null }.
 *  - role: 'local' | 'shared-out' | 'shared-in-edit' | 'shared-in-view' (from tabShareRole).
 *  - copies: activeShareCopies() (recipients of editable / Shared-Drive copies).
 *  - source: when opened from someone else, { fileId, canEdit, manageUrl } for the upstream file.
 *  - manageUrl: the user's OWN master's Drive web url (null if this tab has no own master).
 */
export function activeShareStatus() {
  const s = driveByTab.get(activeTabId());
  // onSharedDrive (R8 fix): a file that natively LIVES on a team Shared Drive (its own driveId set) grants edit
  // access via Drive membership, NOT via app-created copies - so copies/sharedSource are both empty and the role
  // would otherwise fall through to 'local' ("Not shared yet"), contradicting the tab glyph. Pass it through so
  // tabShareRole can return 'shared-drive-master', and surface the flag for the renderer's grant-list reframe.
  const onSharedDrive = !!s?.driveId;
  const role = tabShareRole({ copies: s?.copies, sharedSource: s?.sharedSource, onSharedDrive, ownFileId: s?.fileId, sharedInEdit: !!s?.sharedInEdit });
  const src = s?.sharedSource && s.sharedSource.fileId ? s.sharedSource : null;
  return {
    role,
    onSharedDrive,
    copies: activeShareCopies(),
    source: src ? { fileId: src.fileId, canEdit: src.canEdit === true, manageUrl: getDriveManageUrl(src.fileId) } : null,
    manageUrl: s?.fileId ? getDriveManageUrl(s.fileId) : null,
    // The last live count of direct grants (listActiveShareGrants). NOT a role input: the Share pane shows it only
    // while the live list is still loading, so a shared master never reads "Not shared yet" in that gap.
    outgoingGrants: s?.outgoingGrants || 0,
    ownerOnlySharing: !!s?.sharedInEdit,   // someone else's file, edited directly: the Drive link controls are locked (B6)
    ownerOnlyMessage: OWNER_ONLY_SHARE,
  };
}

/**
 * Resolve a diverged shared COPY (a recipient edited it). Pull = open their version in a new tab;
 * Keep = overwrite their copy with the master (fan-out wins); Fork = unlink it (becomes their own
 * independent diagram). Every version stays recoverable in Drive's file history regardless.
 */
export async function resolveCopyConflict(fileId) {
  const id = activeTabId();
  const s = tabState(id);
  const copy = (s.copies || []).find((c) => c.fileId === fileId);
  if (!copy) return;
  // Phase C: preview the sharer's master ("Your diagram") vs the diverged copy ("Google Drive diagram"). Best-effort
  // + needs a live token; falls back to the text-only modal if absent. The copy's `label` (the recipient's email)
  // names the remote side when Drive omits the revision's lastModifyingUser.
  let token = tokenValid() ? _accessToken : null;
  let preview = {};
  if (token) { try { preview = await buildConflictPreviews({ localData: currentDiagramData(), remoteFileId: fileId, token, remoteByFallback: copy.label || null }); } catch { preview = {}; } }
  const choice = await showConflictModal({ ...conflictActions('copy'), ...preview });
  if (!choice) return;
  // Every branch below reads or replaces the ACTIVE canvas after an await. A tab switch meanwhile made "Keep mine" write
  // the OTHER tab's content into this copy, and "Keep Google Drive" replace the other tab (audit 2026-09-23).
  const stillHere = () => {
    if (activeTabId() === id) return true;
    showToast('You switched diagrams, so the conflict was left for later.', 'info');
    return false;
  };
  // All three outcomes touch Drive (read their copy, or write ours), so acquire a token up front - fork no longer
  // short-circuits before this (it now opens their edit as a tab, which needs a read).
  if (!token) { try { token = await getToken(); } catch { return; } }
  if (!stillHere()) return;

  if (choice === 'keep') {   // Keep mine: overwrite their copy with my live master; re-baseline so it's no longer flagged.
    // A held tab's graph is the thinned one: Keep mine writes it only after the same question an explicit save asks.
    if (s.holdVersion && (!(await confirmHeldSave(id, s)) || !stillHere())) return;
    try {
      const mine = currentDiagramData();
      const meta = await writeFile(fileId, mine, null, token);
      copy.lastRevisionId = meta.headRevisionId || null; copy.lastPushedAt = Date.now(); copy.conflict = false;
      // What the copy now holds, as fanOutToCopies records it: without it the next explicit save wrote the same bytes
      // again, and the recipient got a "changed this file" notice for nothing (review 2026-10-15, A11).
      copy.pushedHash = dataHash(mine);
      persistState(id, s); notify();
      showToast('Overwrote the shared copy with your version ✓', 'success');
    } catch { showError('Could not overwrite the shared copy.'); }
    return;
  }

  // Both "Keep both" and "Keep Google Drive" need to READ the recipient's edited copy first. The copy's baseline is read
  // BEFORE its content, so a later edit of theirs shows up as a new conflict instead of being marked seen.
  let data, copyHead = null, skipped = null;
  try {
    try { copyHead = (await remoteMeta(fileId, token)).headRevisionId || null; } catch { copyHead = null; }
    data = await fetchGraphAuthed(fileId);
    if (!data || !data.graph || !data.type) throw new Error('unreadable');
    skipped = sanitizeForTab(data);
    if (!(await pctx.checkVersionWarning(data.av || null, data.name || 'Shared copy', data))) return;
  } catch { showError('Could not open the shared copy.'); return; }
  if (!stillHere()) return;
  // Their version replaces this canvas or opens beside it: either way, say what this build could not read of it.
  skipReport('Loaded', data.name || 'Shared copy', skipped, data, null, { held: !!newerHoldVersion(skipped, data.type, data.av) });

  if (choice === 'fork') {
    // Keep both: open their edit as its OWN separate tab, then unlink the copy (the master stops syncing to it). Both
    // survive as independent tabs. onImport (NOT adoptDriveFileIntoNewTab) so the sharer's tab keeps its own master.
    pctx.onImport(`${data.name || 'Shared copy'} (their copy)`, pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode);
    applyLoadHold(activeTabId(), skipped, data);
    s.copies = removeCopy(s.copies, fileId); persistState(id, s); notify();
    showToast('Kept both - their copy opened in a new tab ✓', 'success');
    return;
  }

  // choice === 'pull' → Keep Google Drive: accept their edit IN PLACE, mirroring the master B3 pull. The sharer keeps
  // owning their OWN master file (s.fileId is untouched); we just replace the canvas with the recipient's content and
  // mark the tab dirty so the next save persists the accepted content to the master (fan-out then re-converges the
  // copy). Re-baseline the copy to its current head so it isn't re-flagged.
  if (pctx.onReplaceActive) {
    pctx.onReplaceActive(data.name || 'Shared copy', pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode);
    // Set BEFORE the save below: a thinned copy must not be written over the sharer's master (B2 follow-up).
    applyLoadHold(id, skipped, data);
    copy.conflict = false; copy.lastPushedAt = Date.now();
    copy.lastRevisionId = copyHead;
    // The copy holds what this tab now shows. Hashed as the tab would save it (loadedHash: its name, compacted graph),
    // so the next fan-out skips the copy instead of writing their own content back to them (A11).
    copy.pushedHash = loadedHash(id, data);
    // Persist the accepted content to the sharer's OWN master RIGHT AWAY (with explicit "saved" feedback). The canvas
    // swap (onReplaceActive) fires NO graph-change event to arm the autosave timer, so without this the accept sits
    // unsaved and Version History wouldn't show it (the reported gap). The master's baseline is KEPT (drive review A2,
    // 1.24.12): nulling it made doSave skip the cross-device check and overwrite the master unconditionally, on the
    // assumption that a master changed on another device would already be an `s.conflict` - it is not, own masters are
    // never polled, so another device's work was discarded unseen. If the master moved, this save pauses for Review
    // like any other; otherwise it writes as before. interactive:false → no immediate fan-out back to the copy.
    s.dirty = true; s.lastHash = null;
    persistState(id, s); notify();
    let r;
    try { r = await doSave(id, { interactive: false }); } catch { r = 'error'; }
    if (r === 'written' || r === 'uptodate') showToast('Switched to their version - saved ✓', 'success');
    else if (r === 'held') { /* not saved: the warning above says why and what to do */ }
    else if (s.conflict) showToast('Switched to their version. Your diagram also changed on another device - use Review before this saves.', 'warning');
    else showToast('Switched to their version ✓ - will finish saving shortly.', 'info');
  } else {   // defensive fallback (in-place replace unavailable) → open in a new tab
    pctx.onImport(`${data.name || 'Shared copy'} (their copy)`, pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode);
    applyLoadHold(activeTabId(), skipped, data);
    copy.conflict = false;
    copy.lastRevisionId = copyHead;
    persistState(id, s); notify();
    showToast("Opened their version in a new tab ✓", 'success');
  }
}

/** Navbar "Sync paused — review" entry point: resolve whatever diverged on the active tab. A master
 *  conflict first (re-runs the guarded save, which pops its Pull/Keep/Fork modal), else the first
 *  diverged shared copy. Clicking again handles the next, until the tab is back in sync. */
export async function resolveActiveConflict() {
  const id = activeTabId();
  const s = driveByTab.get(id);
  if (!s) return;
  if (s.conflict) { await doSave(id, { interactive: true }); return; }
  const copy = (s.copies || []).find((c) => c && c.conflict);
  if (copy) { await resolveCopyConflict(copy.fileId); return; }
  showToast("Nothing to resolve - you're in sync", 'info');
}

/**
 * Multi-select Save/Share: save each given OPEN tab to Drive (signs in ONCE up front so the loop
 * never pops N consent dialogs, and saves silently so there's no per-tab toast spam), optionally
 * make each "anyone with link" and return a short #gd= URL. Returns a per-tab result list for the
 * picker to render: { tabId, name, status: 'ok' | 'empty' | 'error', fileId?, shareUrl?, error? }.
 * Errors are per-tab — one bad diagram never aborts the rest.
 */
export async function saveTabsToDrive(tabIds, { share = false } = {}) {
  if (!isDriveConfigured()) throw new Error('Google Drive is not configured for this origin.');
  const ids = Array.isArray(tabIds) ? tabIds : [];
  if (!ids.length) return [];
  if (!tokenValid()) await getToken({ prompt: '' });   // one sign-in for the batch
  // Verify the targets' Drive links before saving: an explicit "Save to My Drive" must actually land, so probe
  // for dead links (file deleted/trashed in Drive) and clear them — otherwise the content-hash dedupe in doSave
  // would report "up to date" and silently no-op the write. reconcileDriveLinks clears dead own-master links so
  // the doSave below CREATEs a fresh file instead of skipping.
  try { await reconcileDriveLinks(); } catch (e) { noteError('drive:reconcile', e); /* non-fatal — doSave's own self-heal is the backstop */ }
  const byId = new Map((pctx.getAllTabs ? pctx.getAllTabs() : []).map((t) => [t.id, t]));
  const results = [];
  for (const id of ids) {
    const tab = byId.get(id);
    const name = tab?.name || 'Diagram';
    if (!tab) { results.push({ tabId: id, name, status: 'error', error: 'tab not found' }); continue; }
    const data = dataForTab(tab);
    if (!data.graph || !(data.graph.cells && data.graph.cells.length)) {
      results.push({ tabId: id, name, status: 'empty' }); continue;   // skip empty diagrams
    }
    try {
      // An explicit "Save to My Drive" of a look-only older version makes it a normal diagram, as documented; it was
      // skipped and reported "not signed in" (drive review C9).
      const ls = tabState(id);
      // An explicit "Save to My Drive" of a held tab is the one place it may be written as it is: after the
      // confirmation (confirmHeldSave clears the hold on yes). No leaves it held and unsaved (B2 follow-up).
      if (ls.holdVersion && !(await confirmHeldSave(id, ls))) { results.push({ tabId: id, name, status: 'held' }); continue; }
      if (ls.localOnly) { ls.localOnly = false; persistState(id, ls); }
      const r = await doSave(id, { interactive: false, data });   // token already obtained ⇒ saves silently
      const s = tabState(id);
      if (!s.fileId) { results.push({ tabId: id, name, status: 'error', error: 'not signed in' }); continue; }
      // A tab that already HAS a fileId is not thereby saved: the write can fail, pause on a conflict or be deferred by
      // the guard, and this reported "Saved N ✓" for every one of them (audit 2026-09-23).
      if (r !== 'written' && r !== 'uptodate') {
        const why = s.conflict ? 'changed in Google Drive since your last sync - open it and review' : (r === 'skipped' ? 'not saved' : 'could not be saved');
        results.push({ tabId: id, name, status: 'error', error: why }); continue;
      }
      // A Mode B tab's fileId is someone else's file: Share group made it public in your name and put it in the group
      // link. The Share pane refuses the same thing (B6); `ownerOnly` lets the group modal say why it was left out.
      if (share && s.sharedInEdit) { results.push({ tabId: id, name, status: 'error', error: OWNER_ONLY_SHARE, ownerOnly: true }); continue; }
      let shareUrl = null;
      // Reuse the batch token (don't let shareAnyone fire its own getToken — a redundant GIS round-trip that
      // re-popped the account picker even though we're already signed in).
      if (share) { await shareAnyone(s.fileId, tokenValid() ? _accessToken : null); shareUrl = getDriveShareUrl(s.fileId); }
      results.push({ tabId: id, name, status: 'ok', fileId: s.fileId, shareUrl });
    } catch (e) {
      results.push({ tabId: id, name, status: 'error', error: e.message || 'error' });
    }
  }
  notify();   // per-tab driveByTab state changed → refresh the navbar control
  return results;
}

/** Adopt a read `.dgf` envelope as a new tab linked to `fileId` (shared by the anonymous + authed open paths).
 *  Returns false only when the data isn't a readable Diagramforce diagram. */
async function adoptSharedDiagram(data, fileId) {
  if (!data || !data.graph || !data.type) return false;
  const skipped = sanitizeForTab(data);
  const ok = await pctx.checkVersionWarning(data.av || null, data.name || 'Shared diagram', data);
  if (!ok) return true;   // version warning declined — handled, nothing more to do
  // Mode C: if the recipient is signed in and already forked their own "(changed)" copy of this shared file, offer
  // to open THAT instead of a fresh view (best-effort; needs a token for the My-Drive listing, so anonymous opens
  // just skip the offer and view the original).
  if (tokenValid()) {
    const fork = await offerExistingFork(fileId, data.name || 'Shared diagram');
    if (fork) { await openForkOnce(fork, _accessToken, fork.appProperties?.dfSharedFrom || fileId); return true; }
  }
  pctx.onImport(data.name || 'Shared diagram', pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode);
  const s = tabState(activeTabId());
  const held = !!applyLoadHold(activeTabId(), skipped, data);
  keepDriveName(activeTabId(), s, data.name);
  // Shared File model: the opened file is the upstream SOURCE, not the user's file. Track it as `sharedSource`
  // (no own master yet — created on the first save) so the tab can keep its own My Drive copy AND, if the user
  // has writer permission, fan edits back to the source. `imported` stays false — the new model supersedes it.
  s.fileId = null; s.imported = false;
  // `openedHash`: an anonymous read has no revision id, so a later write-back proves the source unchanged by content.
  s.sharedSource = { fileId, canEdit: null, lastRevisionId: null, lastPushedAt: 0, conflict: false, openedHash: dataHash(data) };
  s.headRevisionId = null; s.lastHash = null; s.lastSavedAt = Date.now();
  persistState(activeTabId(), s); notify();
  skipReport('Opened', data.name || 'Shared diagram', skipped, data, 'Opened shared Google Drive diagram ✓', { held });
  // A #gd= link can't probe canEdit here, so it opens as a VIEW (Copy) share (canEdit null) and creates NOTHING on
  // open - Mode C: it forks to a "<name> (changed)" My-Drive copy on the first edit. Only a KNOWN-editable share
  // (canEdit === true, never the case on this path) would eager-mint its working copy.
  if (s.sharedSource.canEdit === true) ensureSharedWorkingCopy(activeTabId()).catch(() => {});
  return true;
}

/** Open a `#dfg=` group share link: read each member file (anon → authed fallback), then re-assemble the
 *  group on the recipient side via the existing group-import handler (recreates the named group + opens each
 *  diagram as a grouped tab). Public files read with no sign-in; any member that can't be read is skipped (we
 *  report how many opened). Returns true if ≥1 opened.
 *  Each member opens LINKED, never as a plain new diagram (drive review 2026-10-05, B9): plain tabs were each saved
 *  as a new master on open - a copy of every member, and of the owner's own masters when they opened their own
 *  link. A member Drive confirms is yours links to it as its master; any other opens as a view of it (Mode C: no
 *  file until the first edit). A member already open in a tab is not opened twice. */
export async function openGroupFromLink({ name = 'Group', ids = [], color = null, icon = null } = {}) {
  if (!isDriveConfigured()) { showError("This is a Google Drive group link, but Drive isn't set up on this site yet."); return false; }
  if (!Array.isArray(ids) || !ids.length || !pctx.onImportGroup) return false;
  const diagrams = [];
  const ownLoads = [];   // {fileId, data} of each member that opens as your master, re-baselined once its tab exists
  let oldestAv = null, alreadyOpen = 0;
  // What sanitising dropped across the members, and the newest version among those that lost a cell type: one
  // warning for the group (B2 follow-up).
  const skipped = { unknownShapes: 0, unknownLinks: 0, danglingLinks: 0 };
  let newestSkippedAv = null;
  for (const fileId of ids) {
    if (tabHolding(fileId) != null) { alreadyOpen++; continue; }
    // Ownership + the revision baseline come BEFORE the content, so a change between the two reads shows as moved.
    let probe = null;
    if (tokenValid()) { try { probe = await fileOwnership(fileId, _accessToken); } catch { probe = null; } }
    let data = null;
    try { data = await fetchPublicGraph(fileId); }                                  // public read (no sign-in)
    catch { try { data = await fetchGraphAuthed(fileId); } catch { data = null; } } // private member → needs the recipient's access
    if (!data || !data.graph || !data.type) continue;
    const dropped = sanitizeForTab(data);
    for (const k of Object.keys(skipped)) skipped[k] += dropped[k] || 0;
    if ((dropped.unknownShapes || dropped.unknownLinks) && data.av && (!newestSkippedAv || compareSemver(data.av, newestSkippedAv) > 0)) newestSkippedAv = data.av;
    if (data.av && (!oldestAv || compareSemver(data.av, oldestAv) < 0)) oldestAv = data.av;
    const head = (probe && probe.headRevisionId) || null;
    // driveName: a member opened beside a same-named tab is "Plan 2", and its saves keep the file's name (RA2).
    const driveMeta = probe && probe.ownedByMe === true
      ? { driveFileId: fileId, driveHeadRevisionId: head, driveLastHash: dataHash(data), driveLastSavedAt: Date.now(), driveName: data.name || null }
      : { driveSharedSource: { fileId, canEdit: null, lastRevisionId: head, lastPushedAt: 0, conflict: false, sharedBy: (probe && probe.sharedBy) || undefined,
        // No head read (signed out, or the probe failed): the poll checks the content against what was opened before it
        // takes a baseline, as a single #gd= open does (B4). Without it, today's head was taken as seen (S1-10).
        ...(head ? {} : { openedHash: dataHash(data) }) }, driveName: data.name || null };
    driveMeta.driveHoldVersion = newerHoldVersion(dropped, data.type, data.av);   // a thinned member holds its Drive saves
    if (driveMeta.driveFileId) ownLoads.push({ fileId, data });
    diagrams.push({
      name: data.name || 'Diagram',
      diagramType: pctx.normalizeDiagramType(data.type),
      graph: data.graph,
      viewport: data.viewport || null,
      mappingMode: !!data.mappingMode,
      group: name,
      driveMeta,
    });
  }
  if (!diagrams.length) {
    if (!alreadyOpen) return false;   // nothing readable → caller shows the generic share-load error
    showToast(`Every diagram in "${name}" is already open.`, 'info');
    return true;
  }
  // One version check for the whole group (the oldest member drives the warning), mirroring the single-file open.
  const ok = await pctx.checkVersionWarning(oldestAv, `Group "${name}"`, null);
  if (!ok) return true;   // declined — handled, nothing more to do
  pctx.onImportGroup([{ name, icon: icon || null, color: color || null }], diagrams);
  // An own member's baseline is its TAB as it would save (loadedHash), as for every other open (A1): one opened beside
  // a same-named tab is "Plan 2", the name is in the hash, and the next sweep wrote it back under that name (RA1).
  for (const { fileId, data } of ownLoads) {
    const tid = tabHolding(fileId);
    const st = tid != null ? driveByTab.get(tid) : null;
    if (st && st.fileId === fileId) { st.lastHash = loadedHash(tid, data); persistState(tid, st); }
  }
  const unread = ids.length - diagrams.length - alreadyOpen;
  const notes = [unread ? `${unread} couldn't be opened` : '', alreadyOpen ? `${alreadyOpen} already open` : ''].filter(Boolean).join(', ');
  showToast(`Opened shared group "${name}" - ${diagrams.length} diagram${diagrams.length === 1 ? '' : 's'}${notes ? ` (${notes})` : ''} ✓`, unread ? 'warning' : 'success');
  skipReport('Opened', name, skipped, { av: newestSkippedAv });
  return true;
}

/** The OPEN tab holding this Drive file - as its master, or as the shared source it was opened from - or null.
 *  Checked against the live tab list, not driveByTab alone: a closed tab keeps its Drive record (its archive can
 *  be reopened), so the record alone named a tab that was no longer there, and activating it did nothing - the
 *  second "Open with" of a file whose tab had just been closed opened nothing at all. Found in Slot, 1.23.6. */
function tabHolding(fileId, exceptId = null) {
  const open = new Set((pctx.getAllTabs?.() || []).map((t) => t && t.id));
  for (const [id, s] of driveByTab) {
    if (!s || !open.has(id) || id === exceptId) continue;
    if (s.fileId === fileId || (s.sharedSource && s.sharedSource.fileId === fileId)) return id;
  }
  return null;
}

/** The open tab whose OWN file this is - its master, or an unforked view of it - or null. Stricter than tabHolding:
 *  a fork's tab (its own master; sharedSource = the original) does not hold the original here, so the library and
 *  the Picker can still open the original. */
function tabWithFile(fileId) {
  const open = new Set((pctx.getAllTabs?.() || []).map((t) => t && t.id));
  for (const [id, s] of driveByTab) {
    if (!s || !open.has(id)) continue;
    if (s.fileId === fileId || (!s.fileId && s.sharedSource && s.sharedSource.fileId === fileId)) return id;
  }
  return null;
}
/** The open tab whose own Drive file this is, or null (tabWithFile, for storage.js's Browser-archive load). `anyRole`
 *  widens it to tabHolding, so a fork whose original this is counts too: an unforked view's archive asks that way. */
export function driveTabHolding(fileId, { anyRole = false } = {}) {
  if (!fileId) return null;
  return anyRole ? tabHolding(fileId) : tabWithFile(fileId);
}
/** Library / Picker open of a file already open: bring its tab forward instead of a second tab ("X 2") on the same
 *  file, which rewrote its master under another name and gave the first tab a false conflict (drive review C2). */
function focusTabWithFile(fileId, name) {
  const open = tabWithFile(fileId);
  if (open == null) return false;
  pctx.activateTab?.(open);
  showToast(`"${String(name || 'This diagram').replace(/\.dgf$/i, '')}" is already open - switched to its tab.`, 'info');
  return true;
}
/** One open per Drive file at a time (review 2026-10-15, A7). The already-open checks above look at tabs, and an open
 *  makes its tab only once its reads finish, about a second later. Two opens of one file in that window (Drive's "Open
 *  with" twice, two #gd= hash changes, a Picker pick while the library opens it) each made a linked tab, the second
 *  "Plan 2", which wrote that name into the file and gave the first tab a false Review. A second open now waits for
 *  the first and takes its answer; the first one's tab is in front. */
const _openingFile = new Map();   // fileId -> the open in flight
function openOnce(fileId, open) {
  const inFlight = _openingFile.get(fileId);
  if (inFlight) return inFlight;
  const run = Promise.resolve().then(open).finally(() => { if (_openingFile.get(fileId) === run) _openingFile.delete(fileId); });
  _openingFile.set(fileId, run);
  return run;
}
/** "Open my copy" from the existing-copy offer: the copy may be open already (a Picker open of it has no link to the
 *  original, so the original's already-open check missed it), and a second tab on it was the same "Plan 2" (XA1). */
function openForkOnce(fork, token, sharedFrom) {
  return openOnce(fork.id, () => focusTabWithFile(fork.id, fork.name)
    || importDriveFileById(fork.id, fork.name, token, { assumeOwned: true, sharedFrom }));
}

/** Open a `#gd=<fileId>` share link: zero-sign-in anonymous read first, authed direct-open fallback.
 *  A file already open in a tab is brought forward instead of opened again - the case Drive's "Open with"
 *  makes common once it lands in a RUNNING editor (Slot routes it in as a hash change, 1.23.5); before, every
 *  open of the same file was another tab named "<name> 2" on the same master. */
export function loadDriveRef(fileId) { return openOnce(fileId, () => loadDriveRefNow(fileId)); }
async function loadDriveRefNow(fileId) {
  const open = tabHolding(fileId);
  if (open != null) { pctx.activateTab?.(open); return true; }
  // Inside Slot a boot reconnect may be in flight (autoConnectInSlot), and a cold-boot "Open with" lands here at the
  // same moment. Wait for it BEFORE the probe below: without a token the probe was skipped, the anonymous read opened
  // your own public file as someone else's view, and its first edit forked a second file (Slot's review, 2026-10-15).
  // A private file waits too, rather than showing a sign-in the connect is about to make unnecessary. Null
  // everywhere else - browsers never wait.
  if (!tokenValid() && _autoConnect) { try { await _autoConnect; } catch { /* declined → the anonymous read below */ } }
  // Signed in already: ask Drive whose file this is BEFORE the anonymous read. That read succeeds for any public file,
  // so your OWN public diagram opened as someone else's (its first edit then minted a second "X.dgf", B2), and an
  // editable one lost its edit rights and its write-back baseline (B4). A file this account cannot see (drive.file
  // 404s anything not opened through the app) falls through to the anonymous read.
  let hiddenFromApp = false;
  if (tokenValid()) {
    let probe = null;
    try { probe = await fileOwnership(fileId, _accessToken); } catch { probe = null; }
    if (probe) { await importDriveFileById(fileId, 'Diagram', _accessToken, { assumeOwned: probe.ownedByMe === true }); return true; }
    hiddenFromApp = true;
  }
  try {
    const data = await fetchPublicGraph(fileId);
    if (!(await adoptSharedDiagram(data, fileId))) throw new Error('not a Diagramforce diagram');
    // Signed in, yet Drive would not show this account the file, and the PUBLIC read opened it as a view. Under
    // drive.file that is every public file this account never picked - including one it was INVITED TO EDIT, which
    // then forks every edit to a copy and never reaches the original (drive review B4, live 2026-10-06). Only a Picker
    // pick grants the app the file, and the private-share path offers one (showNoDirectAccessModal) while this path,
    // reached first, did not. Say so once, with the pick one click away; loadPickedFile then promotes this view.
    if (hiddenFromApp) showEditViaPickerHint(fileId, data.name);
    return true;
  } catch {
    if (!isDriveConfigured()) {
      // No Google config on this origin (e.g. prod creds not registered yet) → the link
      // can't be read here. One clear message, not the confusing Picker→"not configured" pair.
      showError("This is a Google Drive share link, but Drive isn't set up on this site yet.");
      return false;
    }
    // Private share / very large file / Workspace policy blocked the anonymous read → the recipient must be
    // signed in. If we ALREADY hold a live token this session, open it straight away - no overlay, no second
    // sign-in (item 10). Otherwise this runs on PAGE LOAD with no user gesture, so we can't pop the sign-in
    // ourselves; show an actionable modal whose button IS the gesture and opens THIS file directly. (Slot's boot
    // reconnect was waited for at the top.)
    if (tokenValid()) { await holdUpdateReload(openSharedFileAuthed(fileId)); return true; }   // awaited: one open at a time
    showRestrictedOpenModal(fileId);
    return true;
  }
}

/** Sign in (the click is the required gesture), then read + open the specific shared file the `#gd=` link
 *  names — directly, NOT via the Picker. Falls back to the Picker only if the direct authed read fails (e.g.
 *  the user signed in with an account that wasn't granted access). */
async function openSharedFileAuthed(fileId) {
  try {
    const token = await getToken({ prompt: '' });
    // Ownership probe FIRST. A file the user OWNS (their own diagram opened via Drive "Open with", or a #gd= link
    // to their own file) must link to its OWN id as the MASTER so saves UPDATE it in place. Routing an owned file
    // through adoptSharedDiagram (the shared-SOURCE model) mis-modelled it as foreign → fork-on-edit → a fresh
    // "duplicate" .dgf piling up in Drive on every open (CR, prod). importDriveFileById links an owned file as the
    // master (assumeOwned skips its own probe since we just did it). Since 1.24.12 (B4) a readable NON-owned file
    // goes there too: an editable share opens as a direct-edit (Mode B) master with a baseline, a view as Mode C.
    // adoptSharedDiagram below discarded edit rights and kept no baseline. Only a probe FAILURE still falls through
    // to it. importDriveFileById shows its own errors.
    let probe = null;
    try { probe = await fileOwnership(fileId, token); } catch { probe = null; }
    if (probe) { await importDriveFileById(fileId, 'Diagram', token, { assumeOwned: probe.ownedByMe === true }); return; }
    const data = await fetchGraphAuthed(fileId);
    if (!(await adoptSharedDiagram(data, fileId))) showError("That file isn't a readable Diagramforce diagram.");
  } catch (e) {
    if (e && e.status === 401) { _accessToken = null; notify(); }
    console.error('Diagramforce: open shared file failed:', e);
    // 404 (item #11, confirmed with a recipient account): under the `drive.file` scope a recipient CANNOT
    // files.get a file they didn't create or open via the Picker - so a valid private share still 404s on a
    // direct read. It is NOT "moved or removed". The Picker's "Shared with me" view grants per-file access;
    // importDriveFileById then adopts it (editable when they hold writer). Lead them straight there.
    if (e?.status === 404) {
      // Under drive.file we CANNOT tell "has access but needs the Picker" from "has no access at all" - a file
      // the user didn't create/open 404s either way. So instead of optimistically promising "find it in Shared
      // with me" + auto-popping the Picker (a dead end for a no-access account - e.g. an org-only share opened
      // by an outside account, the reported case), show an honest modal that sets BOTH expectations + points to
      // contacting whoever shared it (deliberately NOT the file owner's identity - we don't have it, and naming
      // it would be a privacy leak), and only opens the Picker on the user's click.
      showNoDirectAccessModal(fileId);
      return;
    }
    // 403 = this Google account genuinely isn't the one the file was shared to.
    const detail = e && e.message ? ` (${e.message})` : '';
    showError(e?.status === 403
      ? 'This Google account does not have access to that diagram. Open it with the account it was shared to.'
      : `Could not open the shared diagram${detail}.`);
    // Last resort: let them locate it with the right account. Held, not awaited: the Picker is Google's iframe, not one
    // of our modals, so nothing else stops an update reload while it is up (review round 2, S1-4). Awaited, a pick of
    // this same file waited on this open (openOnce) and never opened.
    // Not in Slot: the Picker cannot sign in there, and the error above already says what happened (Slot's review).
    if (!pickerBlockedInSlot()) holdUpdateReload(openFromDrive());
  }
}

/** Actionable overlay for a `#gd=` link whose file isn't public (shared with the org / specific people). The
 *  button provides the user gesture the sign-in popup needs, then opens THAT file (the link already has its id). */
function showRestrictedOpenModal(fileId) {
  document.querySelector('.df-drive-open-modal')?.remove();
  preloadDriveAuth();   // prime GIS while the user reads the modal so the "Sign in & open" click opens the popup (not blocked by first-load gesture loss)
  const { footer, close } = buildModal({
    title: 'Sign in to open this diagram',
    className: 'df-drive-open-modal',
    width: '440px',
    bodyStyle: 'padding:16px 20px',
    bodyHtml: `<p style="margin:0;color:var(--text-secondary);line-height:1.5">This diagram has been shared privately. Sign in to your Google account to open this diagram if you have been invited.</p>`,
    footerHtml: '<button class="df-modal__btn" data-act="cancel">Cancel</button><button class="df-modal__btn df-modal__btn--primary" data-act="open" style="margin-left:auto">Sign in &amp; open</button>',
  });
  footer.querySelector('[data-act="cancel"]')?.addEventListener('click', close);
  footer.querySelector('[data-act="open"]')?.addEventListener('click', () => { close(); holdUpdateReload(openSharedFileAuthed(fileId)); });
}

/** Shown after a SIGNED-IN recipient's direct read 404s. Under `drive.file` a 404 is ambiguous - the account may
 *  have access (the Picker's "Shared with me" will list it) OR no access at all (an org-only share opened by an
 *  outside account). We can't distinguish the two from the API, so we state both, point to contacting whoever
 *  shared it (never the owner's identity - we don't have it), and only open the Picker on the user's click. */
function showNoDirectAccessModal(fileId = null) {
  document.querySelector('.df-drive-open-modal')?.remove();
  if (pickerBlockedInSlot()) {
    // The Picker cannot sign in inside Slot, so its button was a dead end (Slot's review, 2026-10-15). Drive's own
    // Open with grants the file and lands it in this tab.
    const { footer, close } = buildModal({
      title: 'Open this shared diagram',
      className: 'df-drive-open-modal',
      width: '460px',
      bodyStyle: 'padding:16px 20px',
      bodyHtml: `<p style="margin:0 0 10px;color:var(--text-secondary);line-height:1.5">This diagram is shared privately, and Google lets Diagramforce read it once you open it from Drive. ${SLOT_OPEN_WITH_ROUTE}</p>
        <p style="margin:0;color:var(--text-secondary);line-height:1.5">If it's not there, your account doesn't have access - contact the person who shared it with you.</p>`,
      footerHtml: '<button class="df-modal__btn df-modal__btn--primary" data-act="cancel" style="margin-left:auto">OK</button>',
    });
    footer.querySelector('[data-act="cancel"]')?.addEventListener('click', close);
    return;
  }
  const { footer, close } = buildModal({
    title: 'Open this shared diagram',
    className: 'df-drive-open-modal',
    width: '460px',
    bodyStyle: 'padding:16px 20px',
    bodyHtml: `<p style="margin:0 0 10px;color:var(--text-secondary);line-height:1.5">This diagram is shared privately. If it was shared with you or your organisation, Google asks you to pick it once: it is on the first tab, or look under <strong>"Shared with me"</strong>.</p>
      <p style="margin:0;color:var(--text-secondary);line-height:1.5">If it's not there, your account doesn't have access - contact the person who shared it with you.</p>`,
    footerHtml: '<button class="df-modal__btn" data-act="cancel">Cancel</button><button class="df-modal__btn df-modal__btn--primary" data-act="open" style="margin-left:auto">Look under &quot;Shared with me&quot;</button>',
  });
  footer.querySelector('[data-act="cancel"]')?.addEventListener('click', close);
  footer.querySelector('[data-act="open"]')?.addEventListener('click', () => {
    close();   // the modal held a pending update reload; the Picker must too (S1-4)
    holdUpdateReload(openFromDrive({ sharedFirst: true, fileId, title: "Open your shared diagram - look under 'Shared with me'" }));
  });
}

// Sticky (owner call 2026-10-08): it stays until its button or its close is clicked - at 12 s it was gone before the
// owner could use it. A pick through Load > Google Drive closes it too (promotePickedView), since it has done its job.
let _pickHintDismiss = null;
function showEditViaPickerHint(fileId, name) {
  const label = String(name || 'This diagram').replace(/\.dgf$/i, '');
  _pickHintDismiss?.();
  if (pickerBlockedInSlot()) {   // no Pick button: the Picker cannot sign in inside Slot (Slot's review, 2026-10-15)
    _pickHintDismiss = showToast(`"${label}" opened as a view. If you were invited to edit it, open it once from this `
      + "account's Drive tab: Shared with me, right-click it, then Open with > Diagramforce.", 'info', { sticky: true });
    return;
  }
  _pickHintDismiss = showToast(`"${label}" opened as a view. If you were invited to edit it, pick it in Google Drive once to edit the original.`,
    'info', { sticky: true, action: { label: 'Pick in Google Drive',
      onClick: () => holdUpdateReload(openFromDrive({ sharedFirst: true, fileId, title: `Pick "${label}" to edit the original` })) } });
}

/** Authenticated read of a file the signed-in user can access (private share / app-created). */
async function fetchGraphAuthed(fileId) {
  const token = await getToken();
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) { const err = new Error(await readErr(res)); err.status = res.status; throw err; }   // .status lets the caller report 403 vs 404
  return JSON.parse(await res.text());
}

// ── Custom Templates library sync (item 17, v1.17.0) ─────────────────────────
// The WHOLE templates library is one Drive file - a plain application/json file marked
// `appProperties.dfKind='templates'` so it does NOT show in the diagram library (myDiagramsQuery matches
// `.dgf`/DGF_MIME only). Cross-device model: pull+merge on connect/boot, push on local change. Deletes
// PROPAGATE via tombstones carried in the file's `deleted` list (the merge + confirm overlay live in
// templates.js / util.mergeTemplatesWithTombstones; see Documentation/drive/sync-model.md, custom-templates sync). Both fns are
// OPPORTUNISTIC: they use an existing valid token and NEVER pop a sign-in (the caller guarantees one).
const LS_TEMPLATES_FILE = 'df.gdrive.templatesFileId';
// OWNED only: a templates file someone else shared (and the user opened once through the Picker) is visible under
// drive.file too. Adopting it merged a stranger's templates in and then PATCHed the user's whole library into THEIR
// file (audit 2026-09-23).
const TEMPLATES_QUERY = "appProperties has { key='dfKind' and value='templates' } and trashed = false and 'me' in owners";
let _templatesFileId = null;
let _templatesHash = null;   // hash of the last-synced {templates, deleted}, so an unchanged push no-ops (no revision)
let _templatesHead = null;   // the templates file's revision this device last pulled or wrote (A9)

function templatesFileId() { return _templatesFileId || localStorage.getItem(LS_TEMPLATES_FILE) || null; }
function setTemplatesFileId(id) {
  _templatesFileId = id || null;
  try { if (id) localStorage.setItem(LS_TEMPLATES_FILE, id); else localStorage.removeItem(LS_TEMPLATES_FILE); }
  catch { /* private mode */ }
}

/** The templates file id, or null when the listing says there is none. A FAILED listing throws: it used to read as
 *  "none", and the push then created a second templates file per device (drive review C5). */
async function findTemplatesFile(token) {
  const cached = templatesFileId();
  if (cached) return cached;
  const res = await fetch(`${API}?q=${encodeURIComponent(TEMPLATES_QUERY)}&fields=files(id)&spaces=drive&pageSize=1&orderBy=modifiedTime desc&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw await driveError(res);
  const j = await res.json();
  const id = j.files?.[0]?.id || null;
  if (id) setTemplatesFileId(id);
  return id;
}

/** Read the Drive templates library file → `{ templates, deleted }`, or null when NO file exists (or no token).
 *  THROWS when Drive could not be read: the caller must then leave Drive alone, because seeding or pushing this
 *  device's library over an unread file overwrote other devices' templates (drive review C5/A9). `deleted` is the
 *  tombstone list (back-compat: a pre-tombstone file has none). Sets the dedupe baseline so an identical push right
 *  after a pull is a no-op. */
export async function pullTemplates() {
  if (!isDriveConfigured() || !tokenValid()) return null;
  const token = _accessToken;
  let id = await findTemplatesFile(token);
  if (!id) return null;
  // The revision this pull reads, taken BEFORE the content: pushTemplates writes only if the file is still there.
  const headOf = async (fid) => { try { return (await remoteMeta(fid, token)).headRevisionId || null; } catch { return null; } };
  let head = await headOf(id);
  let res = await fetch(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (res.status === 404 && templatesFileId() === id) {
    setTemplatesFileId(null);   // the cached file is gone: look the library up afresh before calling it absent
    id = await findTemplatesFile(token);
    if (!id) return null;
    head = await headOf(id);
    res = await fetch(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  }
  if (!res.ok) throw await driveError(res);
  _templatesHead = head;
  const data = JSON.parse(await res.text());
  const templates = Array.isArray(data?.templates) ? data.templates : [];
  const deleted = Array.isArray(data?.deleted) ? data.deleted : [];
  _templatesHash = strongHash(JSON.stringify({ t: templates, d: deleted }));
  return { templates, deleted };
}

/** Write the templates library + its tombstone list to the single Drive file (create or in-place update).
 *  Content-hash deduped on `{templates, deleted}` so an unchanged library never burns a Drive revision. No-ops
 *  (returns false) without a valid token. Returns true on a write or a dedupe skip. Call it only with a library
 *  merged against a fresh `pullTemplates` (templates.js syncTemplatesWithDrive): it overwrites the Drive file. A
 *  failed lookup returns false, never a create. */
export async function pushTemplates(templates, deleted = []) {
  if (!isDriveConfigured() || !tokenValid() || isSessionHalted()) return false;   // superseded window: A7
  // Returns 'moved' when the file changed since the pull this library was merged against: another device saved in
  // between, and writing would drop its change (drive review A9). The caller pulls and merges again.
  const arr = Array.isArray(templates) ? templates : [];
  const del = Array.isArray(deleted) ? deleted : [];
  const contentHash = strongHash(JSON.stringify({ t: arr, d: del }));
  if (templatesFileId() && _templatesHash === contentHash) return true;   // unchanged → skip (no revision)
  const token = _accessToken;
  try {
    const id = templatesFileId() || await findTemplatesFile(token);
    const payload = JSON.stringify({ schema: 'diagramforce-templates', version: 1, av: pctx.appVersion || null, updatedAt: Date.now(), templates: arr, deleted: del });
    const appProperties = { dfKind: 'templates', dfCount: String(arr.length) };
    const boundary = 'dft_' + Math.abs(hashStr(payload)).toString(36);
    let res;
    if (id) {
      if (_templatesHead) {
        let now = null;
        try { now = (await remoteMeta(id, token)).headRevisionId || null; } catch { return false; }   // unreadable: next sync
        if (revisionMoved(_templatesHead, now)) return 'moved';
      }
      res = await fetch(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=multipart&fields=id,headRevisionId&supportsAllDrives=true`, {
        method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary },
        body: multipartBody({ name: TEMPLATES_DRIVE_NAME, appProperties }, payload, boundary),   // name rides along: heals a pre-'[App Data]' file on its next push
      });
    } else {
      const create = (folderId) => {
        const metadata = { name: TEMPLATES_DRIVE_NAME, mimeType: 'application/json', appProperties };
        if (folderId) metadata.parents = [folderId];
        return fetch(`${UPLOAD}?uploadType=multipart&fields=id,headRevisionId,trashed&supportsAllDrives=true`, {
          method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary },
          body: multipartBody(metadata, payload, boundary),
        });
      };
      // As createInMyFolder does for diagrams: a create that comes back `trashed` went into a folder in Drive's trash,
      // so forget it and create once more in a live one (review round 2, S1-7 follow-up).
      const folderId = await ensureFolder(token);
      res = await create(folderId);
      if (folderId && res.ok && (await res.clone().json()).trashed) { forgetFolder(); res = await create(await ensureFolder(token)); }
    }
    // A create that 404s: the cached folder is gone, so the next push finds or makes a live one.
    if (!res.ok) { if (res.status === 404) { setTemplatesFileId(null); if (!id) forgetFolder(); } return false; }
    const j = await res.json();
    if (j.id) setTemplatesFileId(j.id);
    _templatesHash = contentHash;
    _templatesHead = j.headRevisionId || null;   // what this device last wrote: the next push compares against it
    return true;
  } catch (e) { console.warn('Diagramforce: pushTemplates failed', e); return false; }
}

/** Does the ACTIVE tab have a Drive file of its OWN (its master, or a shared file it edits directly)? A view of
 *  someone's file has none: Version history listed nothing for it and said "save this diagram" (review 2026-10-15, A9). */
export function activeHasOwnFile() {
  const s = driveByTab.get(activeTabId());
  return !!(s && s.fileId);
}

/** Was the ACTIVE diagram OPENED from a SHARED file (a `#gd=` link)? Gates "Refresh from sender" — refreshing
 *  pulls the upstream source's latest. Covers the new Shared File model + legacy imported tabs. */
export function activeIsImported() {
  const s = driveByTab.get(activeTabId());
  return !!(s && ((s.sharedSource && s.sharedSource.fileId) || (s.imported && s.fileId)));
}

/** Re-fetch the ACTIVE tab's UPSTREAM source and import the LATEST version (as a new tab) — but only if it
 *  differs from what's open. Reads the shared SOURCE (the sender's file) when the tab was opened from a `#gd=`
 *  link, else the own master. Public files read anonymously; private ones via an authed read (signs in). */
/** Clear a tab's 'refresh' signal and re-baseline to `baseHead`, the revision the pulled content came from (read
 *  BEFORE the content). It used to null the baseline "so the next sweep re-seeds silently" - but a null baseline also
 *  switched doSave's lost-update guard OFF until the next poll, and that poll then baselined to whatever the head was
 *  by then, never loaded here: a collaborator's save in that window was overwritten unseen (audit 2026-09-23). */
// `loaded: false` = the latest opened in ANOTHER tab, so this one has not seen it: a baseline this tab writes against
// (its own file, a source it writes back to) stays put, or the next write overwrote the version it only opened
// elsewhere (review 2026-10-15, A3). A refresh-only pointer still records that the latest was seen.
// A source it writes back to that has moved can never be caught up with: no Refresh pulls into a fork, so the poll raised
// Refresh again every cycle and each push paused for good (RA5). It becomes what a fork's link to its original is
// (sync-model §3), a refresh-only pointer, baselined on the head that was opened.
// A null `baseHead` (the head could not be read: no token, a 503) never replaces a known baseline. The lost-update guard
// runs only with one, so a null let the next save write blind; the worst case of keeping the old one is a Review (A4).
function clearUpstreamRefresh(id, s, baseHead = null, { loaded = true } = {}) {
  if (!s) return;
  let changed = false;
  const src = s.sharedSource;
  const writeBack = !!src && !loaded && src.canEdit === true;
  if (writeBack && baseHead != null && (src.upstreamChanged || src.conflict || revisionMoved(src.lastRevisionId, baseHead))) {
    s.sharedSource = { ...src, canEdit: false, conflict: false, upstreamChanged: false, lastRevisionId: baseHead };   // a new object: the glyph re-renders
    changed = true;
  } else if (src && src.upstreamChanged && !writeBack) {
    src.upstreamChanged = false;
    if (baseHead != null) src.lastRevisionId = baseHead;
    changed = true;
  }
  if (s.upstreamChanged) { s.upstreamChanged = false; s.upstreamAuthor = null; if (loaded && baseHead != null) s.headRevisionId = baseHead; changed = true; }
  if (changed) { persistState(id, s); notify(); }
}

/** The head revision of `fileId`, but only while its content is still `data` (read again after the head, so a save
 *  in between reads as a change, not as a baseline). Null without a token or on any failure. */
async function headIfStill(fileId, data) {
  if (!tokenValid()) return null;
  try {
    const head = (await remoteMeta(fileId, _accessToken)).headRevisionId || null;
    const again = await fetchGraphAuthed(fileId);
    return again && again.graph && dataHash(again) === dataHash(data) ? head : null;
  } catch { return null; }
}

/** Does Refresh pull the original INTO this tab? Only when nothing of yours would be replaced: no fork of your own
 *  (s.fileId + s.sharedSource; a fork is "clean" right after its auto-save, so the dirty flag alone does not protect
 *  it), and no edit Drive lacks. The dirty dot is not that signal: Save to Browser clears it, and a signed-out view's
 *  edits never reach Drive, so Refresh replaced them (review 2026-10-15, A10). `s.dirty` is cleared only by a Drive
 *  save, and `viewEdited` marks a view you changed. Anything else gets the latest in a NEW tab. `viewEdited` counts only
 *  while the tab has no file of its own: it is never cleared on a create, so a tab that became your own master kept it,
 *  and its Refresh opened Review on a clean diagram (review round 2, S1-5 follow-up). */
function refreshesInPlace(id, s) {
  const tab = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id);
  const clean = !!tab && !tab.dirty && !(s && (s.dirty || (s.viewEdited && !s.fileId)));
  const hasOwnFork = !!(s && s.fileId && s.sharedSource && s.sharedSource.fileId);
  return clean && !hasOwnFork;
}
/** The Drive menu names its Refresh item from this: in place it is "Refresh from the original", in a new tab "Open the
 *  original shared diagram". It used to ask whether the tab had any Drive file, true on every tab that shows the item (A9). */
export function activeRefreshesInPlace() {
  const id = activeTabId();
  return refreshesInPlace(id, driveByTab.get(id));
}

export async function reopenLatestFromDrive() {
  const id = activeTabId();
  const s = driveByTab.get(id);
  const srcId = (s && s.sharedSource && s.sharedSource.fileId) || (s && s.fileId);
  if (!srcId) { showToast("This diagram isn't linked to a Google Drive file.", 'info'); return; }
  // Every step below awaits (network, the version warning, the choice modal), and each replace acts on WHATEVER tab is
  // active at that moment. Switching tabs mid-refresh replaced the other tab's canvas with this one's source, which its
  // next sweep then saved into its own master (audit 2026-09-23). Re-check before any replace.
  const stillHere = () => {
    if (activeTabId() === id) return true;
    showToast('You switched diagrams, so the refresh was cancelled.', 'info');
    return false;
  };
  // Baseline BEFORE the content (see clearUpstreamRefresh). Best-effort: needs a token, which a public read may lack.
  let baseHead = null;
  if (tokenValid()) { try { baseHead = (await remoteMeta(srcId, _accessToken)).headRevisionId || null; } catch { baseHead = null; } }
  let data;
  try { data = await fetchPublicGraph(srcId); }            // public → anonymous, no sign-in
  catch {
    try { data = await fetchGraphAuthed(srcId); }          // private → authed (signs in if needed)
    catch { showError('Could not read the latest version from Google Drive.'); return; }
  }
  if (!data || !data.graph || !data.type) { showError('Could not read the latest version from Google Drive.'); return; }
  // Signed out at the start, the head was not read; the authed read may have signed in since. Take the head now, but
  // only if the file still holds what was just read (A4).
  if (baseHead == null) baseHead = await headIfStill(srcId, data);
  if (!stillHere()) return;
  const mine = currentDiagramData();   // snapshot of YOUR current version, BEFORE any overwrite (for the diff + "Keep both")
  // Changed since what's open? Same content ⇒ nothing to import (just clear the nag). A tab that IS this file (your
  // master, a directly edited share) writes its name into it, so a rename there is a change too: reported as "already
  // the latest", the old name was saved back over it (review 2026-10-15, A1). A view or a fork has a name of its own.
  const sameGraph = strongHash(JSON.stringify(mine.graph)) === strongHash(JSON.stringify(data.graph));
  const isTheFile = !!(s && s.fileId === srcId);
  if (sameGraph && (!isTheFile || (data.name || 'Diagram') === mine.name)) { clearUpstreamRefresh(id, s, baseHead); showToast('You already have the latest version', 'info'); return; }
  const skipped = sanitizeForTab(data);
  const ok = await pctx.checkVersionWarning(data.av || null, data.name || 'Diagram', data);
  if (!ok || !stillHere()) return;
  // A held tab and a latest version this page cannot read whole either: pulling it would only swap one thinned graph for
  // another (and replace any edits). The reload comes first (B2 follow-up).
  const latestHold = newerHoldVersion(skipped, data.type, data.av);
  if (latestHold && s && s.holdVersion) {
    showToast(`Refresh needs the update: the latest "${String(data.name || 'Diagram').slice(0, 80)}" also has parts made with Diagramforce ${latestHold} `
      + 'that this page could not read. Reload the page to get the update, then use Refresh.', 'warning', { sticky: true });
    return;
  }
  // Each branch below keeps its own line; this one says what this build could not read of the latest (B2 follow-up).
  const reportSkipped = () => skipReport('Loaded', data.name || 'Diagram', skipped, data, null, { held: !!latestHold });
  const type = pctx.normalizeDiagramType(data.type);
  const priorHold = (s && s.holdVersion) || null;   // "your version" kept apart below is the graph this tab held

  // DIRECT-EDIT shared file (you can edit it): refreshing could overwrite YOUR version, so offer an explicit choice -
  // accept the latest in place, or keep your version as a SEPARATE diagram. (No "Keep mine" push-back: that's the
  // sharer's overwrite-Drive option.) Best-effort side-by-side diff preview, like the sharer's Review modal.
  if (s && s.sharedInEdit && pctx.onReplaceActive) {
    let preview = {};
    if (!sameGraph && pctx.renderThumbnail) {
      const noGhost = (d) => ({ added: d.added, removed: d.removed, changed: d.changed });
      preview = {
        localPreview: { graph: mine.graph, shapes: countDiagramShapes(mine.graph.cells), by: 'you', when: '', diff: noGhost(diffGraphs(data.graph, mine.graph)) },
        remotePreview: { graph: data.graph, shapes: countDiagramShapes(data.graph.cells), by: s.upstreamAuthor || '', when: '', diff: noGhost(diffGraphs(mine.graph, data.graph)) },
      };
    }
    // Only the name changed: nothing of yours to keep apart, so no choice to make.
    const choice = sameGraph ? 'pull' : await showConflictModal({ ...conflictActions('refresh'), ...preview });
    if (!choice) return;   // dismissed → leave the refresh signal up for later
    if (!stillHere()) return;
    pctx.onReplaceActive(data.name || 'Diagram', type, data.graph, data.viewport || null, data.mappingMode, { adoptName: true });
    clearUpstreamRefresh(id, s, baseHead);
    if (s) { keepDriveName(id, s, data.name); s.lastHash = loadedHash(id, data); persistState(id, s); }   // the canvas now IS Drive's content - no no-op write
    applyLoadHold(id, skipped, data);
    if (choice === 'fork') {
      // Keep both: the latest now fills THIS (linked) tab; re-open your prior version as a NEW independent diagram.
      pctx.onImport(`${mine.name || 'Diagram'} (your version)`, pctx.normalizeDiagramType(mine.type), mine.graph, mine.viewport || null, mine.mappingMode);
      holdTabDriveSaves(activeTabId(), priorHold);   // still the thinned graph: it stays held
      showToast('Kept both - your version is now a separate diagram ✓', 'success');
    } else {
      showToast('Refreshed to the latest version ✓', 'success');
    }
    reportSkipped();
    return;
  }

  // Other cases (a view you only READ, or a fork that's your OWN file): a clean one pulls IN PLACE, anything else gets
  // the latest in a NEW tab (refreshesInPlace).
  let inPlace = !!(refreshesInPlace(id, s) && pctx.onReplaceActive);
  // A held tab of your own with edits: the Review below would ask to save its thinned graph, which the hold refuses.
  // Refresh here means "bring the whole diagram back", so it pulls in place once the edits' loss is confirmed.
  if (!inPlace && priorHold && isTheFile && !s.imported && pctx.onReplaceActive) {
    const tabName = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id)?.name || data.name || 'This diagram';
    const okPull = await confirmModal({
      title: 'Replace your edits with the Google Drive version?',
      message: `"${String(tabName).slice(0, 80)}" is missing parts made with Diagramforce ${priorHold}. Refresh brings the whole diagram back from Google Drive and replaces the edits you made here since it opened.`,
      okLabel: 'Refresh', cancelLabel: 'Cancel', tone: 'danger',
    });
    if (!okPull || !stillHere()) return;
    inPlace = true;
  }
  // Your OWN diagram with edits Drive lacks: the newer version is your file, not someone's original. Opened as a view
  // of it, its first edit forked a copy stamped as shared from your master, hid the master in Load, and the copy's push
  // wrote "(original)" over it (review round 2, S1-2). Edited and changed elsewhere is a conflict, so Review asks:
  // Keep mine, Keep both or Keep Google Drive. The save's guard sees the moved head; `conflict` stops its dedupe from
  // answering "up to date" when the edits were undone. Not a legacy imported tab: its file is the SENDER's, and an
  // interactive save there wrote your edits into it with no Review when its head had not moved.
  if (isTheFile && !s.imported && !inPlace) {
    s.conflict = true; notify();
    await doSave(id, { interactive: true });
    return;
  }
  const wroteBack = !!(s && s.sharedSource && s.sharedSource.canEdit === true);
  clearUpstreamRefresh(id, s, baseHead, { loaded: inPlace });
  const stoppedWriteBack = wroteBack && s.sharedSource.canEdit === false;   // RA5: say so, the push toast promised a resume
  const noWriteBack = stoppedWriteBack ? ' Your copy no longer updates the original.' : '';
  if (inPlace) {
    pctx.onReplaceActive(data.name || 'Diagram', type, data.graph, data.viewport || null, data.mappingMode, { adoptName: isTheFile });
    // Your own master pulled in place (A5): the canvas IS Drive's head now, so the next sweep has nothing to write.
    if (isTheFile) { keepDriveName(id, s, data.name); s.lastHash = loadedHash(id, data); s.dirty = false; persistState(id, s); notify(); }
    applyLoadHold(id, skipped, data);   // the whole diagram is back: the hold lifts
    showToast('Refreshed to the latest version ✓', 'success');
    reportSkipped();
  } else {
    // The original is someone's file (your own master went to Review above), so its new tab is a VIEW of it (Mode C):
    // no file until its first edit. As a plain tab it was saved as a new master on open, on every click (drive review, A3).
    const other = tabHolding(srcId, id);
    if (other != null) {
      pctx.activateTab?.(other);
      showToast(`The original is already open in another tab - use Refresh there for the latest.${noWriteBack}`, 'info');
      return;
    }
    // No head read (signed out, or the read failed): the poll checks the content against what was opened before it
    // takes a baseline, as the group link does (S1-10). Without it, today's head was taken as seen, and the write-back
    // went out over a collaborator's save. Hashed before the import, which takes the graph.
    const openedHash = baseHead ? null : dataHash(data);
    pctx.onImport(`${data.name || 'Diagram'} (original)`, type, data.graph, data.viewport || null, data.mappingMode);
    const nid = activeTabId();
    const ns = tabState(nid);
    applyLoadHold(nid, skipped, data);
    const src = (s && s.sharedSource) || {};
    ns.fileId = null; ns.imported = false; ns.headRevisionId = null; ns.lastHash = null; ns.lastSavedAt = Date.now();
    ns.sharedSource = { fileId: srcId, canEdit: null, lastRevisionId: baseHead, lastPushedAt: 0, conflict: false, sharedBy: src.sharedBy,
      ...(openedHash ? { openedHash } : {}) };
    persistState(nid, ns); notify();
    showToast(stoppedWriteBack ? `Opened the original in a new tab - your copy is kept.${noWriteBack}` : 'Opened the original in a new tab - your copy is kept ✓', stoppedWriteBack ? 'info' : 'success');
    reportSkipped();
  }
}

// ── Phase 3: Version history (Drive per-file revisions) ──────────────────────────
/** The active tab's Drive file id (the master / opened file whose history we show), or null. */
function activeFileId() { return driveByTab.get(activeTabId())?.fileId || null; }
/** A usable token, reusing a still-valid cached one; prompts consent only on a first connect. Throws if declined. */
function ensureToken() { return tokenValid() ? Promise.resolve(_accessToken) : getToken({ prompt: '' }); }
/** Read a specific revision's `.dgf` content (the diagram envelope). Throws (typed `.status`) on a Drive error. */
async function fetchRevisionData(fileId, revisionId, token) {
  const res = await fetch(`${API}/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw await driveError(res);
  return JSON.parse(await res.text());
}

/**
 * List the ACTIVE diagram's Drive revisions, NEWEST-FIRST: {id, modifiedTime, size, sizeLabel, keepForever,
 * by}. Throws on a Drive error (the History modal surfaces it). `drive.file` is *expected* to grant revisions
 * on app-created files; a 403 here just degrades to the modal's error state. [] when the tab has no file.
 */
export async function listRevisions() {
  if (!isDriveConfigured()) throw new Error('Google Drive is not configured for this origin.');
  const fileId = activeFileId();
  if (!fileId) return [];
  const token = await ensureToken();
  const fields = 'nextPageToken,revisions(id,modifiedTime,size,keepForever,lastModifyingUser(displayName,emailAddress,me))';
  // Every page: Drive lists revisions OLDEST first, so page 1 alone dropped the NEWEST ones on a long history (drive
  // review C12). Bounded, like the library listing.
  const all = [];
  let pageToken = null;
  for (let page = 0; page < 10; page++) {
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}/revisions?fields=${encodeURIComponent(fields)}&pageSize=200&supportsAllDrives=true${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error(await readErr(res));
    const j = await res.json();
    all.push(...(j.revisions || []));
    pageToken = j.nextPageToken || null;
    if (!pageToken) break;
  }
  return sortRevisions(all).map((r) => ({
    id: r.id, modifiedTime: r.modifiedTime || null, size: r.size != null ? Number(r.size) : null,
    sizeLabel: revisionSizeLabel(r.size), keepForever: !!r.keepForever,
    by: revisionAuthorLabel(r.lastModifyingUser),   // own save → "you" (Drive's `me`); else email when given, else name
  }));
}

/**
 * READ a revision's content for in-place inspection (thumbnail + element count) WITHOUT opening a tab. Returns
 * the sanitized { name, type, graph, viewport } or null if it isn't a readable Diagramforce diagram / on a Drive
 * error. Drive-only; the History modal's per-version eye-preview uses it. Never mutates the active diagram.
 */
export async function readRevision(revisionId) {
  const fileId = activeFileId();
  if (!fileId) return null;
  try {
    const token = await ensureToken();
    const data = await fetchRevisionData(fileId, revisionId, token);
    if (!data || !data.graph || !data.type) return null;
    pctx.sanitizeGraphJSON(data.graph);
    // isActiveFile: is the active tab still linked to the file this revision came from? The fetch awaited, and a
    // caller that compares the revision with the live canvas (Change Review) must not use another diagram's.
    return { name: data.name || null, type: pctx.normalizeDiagramType(data.type), graph: data.graph, viewport: data.viewport || null,
      isActiveFile: activeFileId() === fileId };
  } catch (e) {
    if (e && e.status === 401) { _accessToken = null; notify(); }   // surface re-auth via the navbar, then degrade
    return null;
  }
}

/** VIEW a past revision: open it READ-ONLY (a new UNLINKED tab) for inspection — editing+saving it forks a
 *  fresh diagram, it can't overwrite the master. Returns true on success. */
export async function viewRevision(revisionId, fallbackName) {
  const fileId = activeFileId();
  if (!fileId) { showError("This diagram isn't linked to a Google Drive file."); return false; }
  try {
    const token = await ensureToken();
    const data = await fetchRevisionData(fileId, revisionId, token);
    if (!data || !data.graph || !data.type) { showError("That version isn't a readable Diagramforce diagram."); return false; }
    const skipped = sanitizeForTab(data);
    const ok = await pctx.checkVersionWarning(data.av || null, data.name || fallbackName || 'Diagram', data);
    if (!ok) return false;
    pctx.onImport(`${data.name || fallbackName || 'Diagram'} (older version)`, pctx.normalizeDiagramType(data.type), data.graph, data.viewport || null, data.mappingMode);
    // Look-only: set BEFORE the import's deferred boundary save runs, so no master is minted for it.
    { const nid = activeTabId(); const ns = tabState(nid); ns.localOnly = true; persistState(nid, ns); }
    const held = !!applyLoadHold(activeTabId(), skipped, data);   // its Save as new would write the thinned graph
    notify();   // a new (unlinked) tab is active — refresh the navbar
    skipReport('Opened', `${data.name || fallbackName || 'Diagram'} (older version)`, skipped, data,
      'Opened an older version to look at ✓', { held });   // the navbar's words (S1-11): the canvas is editable
    return true;
  } catch (e) {
    showError('Could not open that version: ' + (e?.message || 'see console.'));
    return false;
  }
}

/**
 * RESTORE a past revision: re-upload its content as a NEW head revision (non-destructive — the current
 * version is pushed into history, fully recoverable), then make it the working tab via the shared
 * adopt-into-new-tab path (prior tab unlinked as a local backup). Intentionally un-guarded: restoring only
 * ADDS a revision, so a concurrent remote change is preserved, not lost. Returns true on success.
 */
export async function restoreRevision(revisionId) {
  const id = activeTabId();
  const fileId = activeFileId();
  if (!fileId) { showError("This diagram isn't linked to a Google Drive file."); return false; }
  // The diagram keeps its CURRENT name: the restore brings back content, and the Drive file keeps its name too. The
  // linked tab used to be "<name> (restored)", which the next sweep wrote into the file (review 2026-10-15, A1).
  const tabName = (pctx.getAllTabs ? pctx.getAllTabs() : []).find((t) => t && t.id === id)?.name || null;
  try {
    const token = await ensureToken();
    const data = await fetchRevisionData(fileId, revisionId, token);
    if (!data || !data.graph || !data.type) { showError("That version isn't a readable Diagramforce diagram."); return false; }
    // Sanitize + version-check BEFORE the irreversible writeFile, so declining the version warning leaves
    // the master untouched (writeFile-then-decline would otherwise mutate Drive with no tab adopting it).
    const skipped = sanitizeForTab(data);
    const proceed = await pctx.checkVersionWarning(data.av || null, data.name || 'Diagram', data);
    if (!proceed) return false;
    // Restore WRITES at once: this build's thinned read of a newer release's version would become the head (B2 follow-up).
    const hold = newerHoldVersion(skipped, data.type, data.av);
    if (hold) { heldWriteRefusal('Restore', tabName || data.name, hold); return false; }
    if (tabName) data.name = saveName(id, tabName);   // the file's own name when the tab shows another ("Plan 2", RA2)
    const written = await writeFile(fileId, data, null, token);   // old content → new head revision
    const s = tabState(id);
    // The tab kept as a local backup takes the label, so the restored one opens under the plain name.
    const name = tabName || data.name || 'Diagram';
    pctx.renameTabLocal?.(id, `${name} (before restore)`);
    // Baseline = the revision the restore just WROTE (it carries exactly this content).
    const ok = await adoptDriveFileIntoNewTab({ oldTabId: id, data, fileId, copies: s.copies, label: name, token, alreadyValidated: true, headRevisionId: (written && written.headRevisionId) || null });
    if (ok) skipReport('Restored', name, skipped, data, 'Restored an earlier version - your previous version is kept in history ✓');
    return ok;
  } catch (e) {
    if (e && e.status === 401) { _accessToken = null; notify(); showError('Google sign-in expired - click the Drive icon to sign in again.'); }
    else showError('Could not restore that version: ' + (e?.message || 'see console.'));
    return false;
  }
}

/** PIN / UNPIN a revision (`keepForever`) so Drive's ~30-day / 100-revision auto-purge won't remove it. */
export async function pinRevision(revisionId, keep) {
  const fileId = activeFileId();
  if (!fileId) { showError("This diagram isn't linked to a Google Drive file."); return false; }
  try {
    const token = await ensureToken();
    const res = await fetch(`${API}/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}?supportsAllDrives=true`, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ keepForever: !!keep }),
    });
    if (!res.ok) throw new Error(await readErr(res));
    return true;
  } catch (e) {
    showError('Could not update the pin: ' + (e?.message || 'see console.'));
    return false;
  }
}

/** 32-bit Java-style string hash. Kept for multipart boundaries and for reading hashes stored before 1.24.13
 *  (hashMatches). Not for "is this content unchanged": "Aa" and "BB" hash alike in the same position, so such an
 *  edit was taken for no change and never saved (drive review A11). */
function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = (h << 5) - h + s.charCodeAt(i); h |= 0; }
  return h;
}
/** 53-bit content hash (cyrb53: two multiplicative 32-bit lanes), returned as a string so it never equals a legacy
 *  numeric hash. The dedupe key for "Drive already has this". */
function strongHash(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'h' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
