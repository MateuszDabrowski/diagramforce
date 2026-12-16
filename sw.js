/* Diagramforce service worker - offline app cache.
 *
 * Copyright (c) 2026 Mateusz Dąbrowski. Free to use, change and share, commercial use included, as long as this
 * notice stays. Licensed under the EUPL 1.2.
 *
 * The app is fully static. We use a cache-first strategy keyed on CACHE_VERSION
 * so that a version bump (changing CACHE_VERSION + all `?v=` query strings) lands
 * in a fresh cache and the old cache is purged on activation.
 *
 * CACHE_VERSION is the CACHE key `RELEASE.DEV_BUILD` (e.g. 1.24.1.3), NOT the
 * displayed release (js/persistence.js APP_VERSION, e.g. 1.24.1). `npm run bump`/`bump:dev`
 * keep CACHE_VERSION in lockstep with every `?v=`; version-consistency.test.js enforces it.
 */

const CACHE_VERSION = '1.30.2';
const CACHE_NAME = `diagramforce-v${CACHE_VERSION}`;

// Same-origin assets to pre-cache on install. Anything not listed here is
// fetched on demand and cached opportunistically (still same-origin only).
const PRECACHE_URLS = [
  './',
  './index.html',
  // Standalone legal pages (self-contained, no versioned assets; refreshed when the
  // cache name changes on each version bump).
  './privacy.html',
  './terms.html',
  './support.html',
  './assets/support.js',   // support.html's runtime email-obfuscation script (no ?v= — refreshed by cache name)
  // App CSS
  `./css/variables.css?v=${CACHE_VERSION}`,
  `./css/theme.css?v=${CACHE_VERSION}`,
  `./css/layout.css?v=${CACHE_VERSION}`,
  `./css/toolbar.css?v=${CACHE_VERSION}`,
  `./css/stencil.css?v=${CACHE_VERSION}`,
  `./css/properties.css?v=${CACHE_VERSION}`,
  `./css/tabs.css?v=${CACHE_VERSION}`,
  `./css/canvas.css?v=${CACHE_VERSION}`,
  `./css/modals.css?v=${CACHE_VERSION}`,
  // App JS — every statically-imported module the app needs to boot. All are
  // eager ES imports (no dynamic import() anywhere), so all are boot-critical:
  // omitting any one reintroduces the silent offline-crash this list prevents.
  `./js/a11y.js?v=${CACHE_VERSION}`,
  `./js/theme-boot.js?v=${CACHE_VERSION}`,   // classic <head> script, not in app.js's import graph
  `./js/boot-watchdog.js?v=${CACHE_VERSION}`,   // classic <head> script, not in app.js's import graph
  `./js/app.js?v=${CACHE_VERSION}`,
  `./js/brand-palette.js?v=${CACHE_VERSION}`,
  `./js/canvas.js?v=${CACHE_VERSION}`,
  `./js/canvas/context.js?v=${CACHE_VERSION}`,
  `./js/canvas/focus-state.js?v=${CACHE_VERSION}`,
  `./js/canvas/join-lanes.js?v=${CACHE_VERSION}`,
  `./js/canvas/shared-run.js?v=${CACHE_VERSION}`,
  `./js/canvas/router.js?v=${CACHE_VERSION}`,
  `./js/canvas/z-tiers.js?v=${CACHE_VERSION}`,
  `./js/canvas/icon-refresh.js?v=${CACHE_VERSION}`,
  `./js/canvas/link-styles.js?v=${CACHE_VERSION}`,
  `./js/canvas/link-runtime.js?v=${CACHE_VERSION}`,
  `./js/canvas/link-classifier.js?v=${CACHE_VERSION}`,
  `./js/canvas/auto-layout.js?v=${CACHE_VERSION}`,
  `./js/canvas/layout-core.js?v=${CACHE_VERSION}`,
  `./js/canvas/flow-layout.js?v=${CACHE_VERSION}`,
  `./js/canvas/flow-label-placement.js?v=${CACHE_VERSION}`,
  `./js/canvas/migration.js?v=${CACHE_VERSION}`,
  `./js/canvas/crossing-bumps.js?v=${CACHE_VERSION}`,
  `./js/canvas/review-overlay.js?v=${CACHE_VERSION}`,
  `./js/canvas/diagram-check.js?v=${CACHE_VERSION}`,
  `./js/canvas/capture-overlay.js?v=${CACHE_VERSION}`,
  `./js/canvas/overlay-layer.js?v=${CACHE_VERSION}`,
  `./js/canvas/lifeline-undo.js?v=${CACHE_VERSION}`,
  `./js/canvas/viewport.js?v=${CACHE_VERSION}`,
  `./js/canvas/line-style.js?v=${CACHE_VERSION}`,
  `./js/canvas/mobile.js?v=${CACHE_VERSION}`,
  `./js/canvas/external-labels.js?v=${CACHE_VERSION}`,
  `./js/canvas/selection-viz.js?v=${CACHE_VERSION}`,
  `./js/canvas/cell-tooltip.js?v=${CACHE_VERSION}`,
  `./js/canvas/spacing-guides.js?v=${CACHE_VERSION}`,
  `./js/canvas/embedding.js?v=${CACHE_VERSION}`,
  `./js/canvas/gantt-dep-route.js?v=${CACHE_VERSION}`,
  `./js/canvas/gantt-drag.js?v=${CACHE_VERSION}`,
  `./js/clipboard.js?v=${CACHE_VERSION}`,
  `./js/clone-cells.js?v=${CACHE_VERSION}`,
  // Pure Gantt geometry leaves — promoted out of js/canvas/ (S8): imported by shapes/components/
  // table-view/etc. with NO canvas-graph dependency, so they live in js/ as shared leaves.
  `./js/gantt-layout.js?v=${CACHE_VERSION}`,
  `./js/gantt-scale.js?v=${CACHE_VERSION}`,
  `./js/data-export.js?v=${CACHE_VERSION}`,
  `./js/er-markers.js?v=${CACHE_VERSION}`,
  `./js/feedback.js?v=${CACHE_VERSION}`,
  `./js/field-model.js?v=${CACHE_VERSION}`,
  `./js/venn-model.js?v=${CACHE_VERSION}`,
  `./js/history.js?v=${CACHE_VERSION}`,
  `./js/comments.js?v=${CACHE_VERSION}`,
  `./js/comments-list.js?v=${CACHE_VERSION}`,
  `./js/sql-join.js?v=${CACHE_VERSION}`,
  `./js/sql-lineage.js?v=${CACHE_VERSION}`,
  `./js/icons.js?v=${CACHE_VERSION}`,
  `./js/image-component.js?v=${CACHE_VERSION}`,
  `./js/keyboard.js?v=${CACHE_VERSION}`,
  `./js/markdown.js?v=${CACHE_VERSION}`,
  `./js/menu.js?v=${CACHE_VERSION}`,
  `./js/menu-layout.js?v=${CACHE_VERSION}`,
  `./js/mermaid-import.js?v=${CACHE_VERSION}`,
  `./js/official-shapes.js?v=${CACHE_VERSION}`,
  `./js/official-templates.js?v=${CACHE_VERSION}`,
  `./js/persistence.js?v=${CACHE_VERSION}`,
  `./js/present.js?v=${CACHE_VERSION}`,
  `./js/persistence/context.js?v=${CACHE_VERSION}`,
  `./js/persistence/df-format.js?v=${CACHE_VERSION}`,
  `./js/persistence/diagram-schema.js?v=${CACHE_VERSION}`,
  `./js/persistence/drive-sync-logic.js?v=${CACHE_VERSION}`,
  `./js/persistence/host-env.js?v=${CACHE_VERSION}`,
  `./js/persistence/external-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/image-export.js?v=${CACHE_VERSION}`,
  `./js/persistence/migration-bridge.js?v=${CACHE_VERSION}`,
  `./js/persistence/remote-store.js?v=${CACHE_VERSION}`,
  `./js/persistence/share-orchestration.js?v=${CACHE_VERSION}`,
  `./js/persistence/versioning.js?v=${CACHE_VERSION}`,
  `./js/persistence/json-pipeline.js?v=${CACHE_VERSION}`,
  `./js/persistence/flow-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/flow-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/flow-xml.js?v=${CACHE_VERSION}`,
  `./js/persistence/mapping-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/datagraph-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/role-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/objects-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/objects-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/context-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/context-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/transform-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/transform-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/agent-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/agent-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/latency-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/latency-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/insight-import.js?v=${CACHE_VERSION}`,
  `./js/persistence/metric-lineage.js?v=${CACHE_VERSION}`,
  `./js/persistence/sql-convert.js?v=${CACHE_VERSION}`,
  `./js/persistence/sql-import.js?v=${CACHE_VERSION}`,
  `./js/embed.js?v=${CACHE_VERSION}`,
  `./js/embed-flag.js?v=${CACHE_VERSION}`,
  `./js/persistence/storage.js?v=${CACHE_VERSION}`,
  `./js/properties.js?v=${CACHE_VERSION}`,
  `./js/properties/color-schema.js?v=${CACHE_VERSION}`,
  `./js/properties/context.js?v=${CACHE_VERSION}`,
  `./js/properties/convert.js?v=${CACHE_VERSION}`,
  `./js/properties/field-editor.js?v=${CACHE_VERSION}`,
  `./js/properties/link-props.js?v=${CACHE_VERSION}`,
  `./js/properties/render-core.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-core.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-flow.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-venn.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-gantt.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-org.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-process.js?v=${CACHE_VERSION}`,
  `./js/properties/renderers-sequence.js?v=${CACHE_VERSION}`,
  `./js/properties/type-meta.js?v=${CACHE_VERSION}`,
  `./js/properties/widgets.js?v=${CACHE_VERSION}`,
  `./js/selection.js?v=${CACHE_VERSION}`,
  `./js/selection/resize-handles.js?v=${CACHE_VERSION}`,
  `./js/selection/context-menu.js?v=${CACHE_VERSION}`,
  `./js/shapes.js?v=${CACHE_VERSION}`,
  `./js/shapes/context.js?v=${CACHE_VERSION}`,
  `./js/shapes/fields.js?v=${CACHE_VERSION}`,
  `./js/shapes/markdown-fo.js?v=${CACHE_VERSION}`,
  `./js/shapes/ports.js?v=${CACHE_VERSION}`,
  `./js/shapes/raci.js?v=${CACHE_VERSION}`,
  `./js/shapes/task-sequence.js?v=${CACHE_VERSION}`,
  `./js/shapes/org.js?v=${CACHE_VERSION}`,
  `./js/shapes/gantt.js?v=${CACHE_VERSION}`,
  `./js/shapes/data-object.js?v=${CACHE_VERSION}`,
  `./js/shapes/flow.js?v=${CACHE_VERSION}`,
  `./js/shapes/venn.js?v=${CACHE_VERSION}`,
  `./js/shapes/bpmn-flow.js?v=${CACHE_VERSION}`,
  `./js/shapes/core.js?v=${CACHE_VERSION}`,
  `./js/share-codec.js?v=${CACHE_VERSION}`,
  `./js/stencil.js?v=${CACHE_VERSION}`,
  `./js/storage-ui.js?v=${CACHE_VERSION}`,
  `./js/components.js?v=${CACHE_VERSION}`,
  `./js/components/stencil-kit.js?v=${CACHE_VERSION}`,
  `./js/table-view.js?v=${CACHE_VERSION}`,
  `./js/table-view/builders.js?v=${CACHE_VERSION}`,
  `./js/table-view/flow-table.js?v=${CACHE_VERSION}`,
  `./js/table-view/gantt-plan.js?v=${CACHE_VERSION}`,
  `./js/walkthrough.js?v=${CACHE_VERSION}`,
  `./js/whats-new.js?v=${CACHE_VERSION}`,
  `./js/tabs.js?v=${CACHE_VERSION}`,
  `./js/tabs/context.js?v=${CACHE_VERSION}`,
  `./js/tabs/diagram-types.js?v=${CACHE_VERSION}`,
  `./js/tabs/new-diagram-modal.js?v=${CACHE_VERSION}`,
  `./js/tabs/close-manager.js?v=${CACHE_VERSION}`,
  `./js/tabs/device-only.js?v=${CACHE_VERSION}`,
  `./js/tabs/join-colours.js?v=${CACHE_VERSION}`,
  `./js/toolbar/layout-suggest.js?v=${CACHE_VERSION}`,
  `./js/persistence/diagram-palette.js?v=${CACHE_VERSION}`,
  `./js/tabs/session-store.js?v=${CACHE_VERSION}`,
  `./js/tabs/single-window.js?v=${CACHE_VERSION}`,
  `./js/diagnostics.js?v=${CACHE_VERSION}`,
  `./js/update-reload.js?v=${CACHE_VERSION}`,
  `./js/toolbar/diagnostics-report.js?v=${CACHE_VERSION}`,
  `./js/templates.js?v=${CACHE_VERSION}`,
  `./js/theme.js?v=${CACHE_VERSION}`,
  `./js/toolbar.js?v=${CACHE_VERSION}`,
  `./js/toolbar/context.js?v=${CACHE_VERSION}`,
  `./js/toolbar/flow-animation.js?v=${CACHE_VERSION}`,
  `./js/toolbar/display-options.js?v=${CACHE_VERSION}`,
  `./js/toolbar/review.js?v=${CACHE_VERSION}`,
  `./js/toolbar/save-manager.js?v=${CACHE_VERSION}`,
  `./js/toolbar/load-manager.js?v=${CACHE_VERSION}`,
  `./js/toolbar/drive-history.js?v=${CACHE_VERSION}`,
  `./js/toolbar/sync-control.js?v=${CACHE_VERSION}`,
  `./js/util.js?v=${CACHE_VERSION}`,
  `./js/util/geometry.js?v=${CACHE_VERSION}`,
  // Vendored libraries
  `./assets/vendor/joint.min.js?v=${CACHE_VERSION}`,
  `./assets/vendor/pako.min.js?v=${CACHE_VERSION}`,
  `./assets/vendor/gifenc.esm.js?v=${CACHE_VERSION}`,
  // SLDS icon sprites: icons.init() fetches all five on every boot, before the canvas exists, so they are boot-critical
  // (about 1 MB raw, 340 KB transferred). No `?v=` (icons.js fetches the bare path); the versioned cache name busts them.
  './assets/icons/standard-sprite.svg',
  './assets/icons/utility-sprite.svg',
  './assets/icons/action-sprite.svg',
  './assets/icons/custom-sprite.svg',
  './assets/icons/doctype-sprite.svg',
  // Static images
  './assets/logo.png',
  './assets/favicon.png',
  // PWA install assets (manifest + home-screen/dock icons)
  './manifest.json',
  './assets/icon-192.png',
  './assets/icon-512.png',
  // Official template library (official-templates.js fetches these same-origin; no ?v= — the
  // versioned cache name busts them on every bump). Add a line here per new templates/*.json.
  './templates/data360-contact-mapping.json',
  './templates/data360-latency-timeline.json',
  './templates/mce-email-data-views.json',
  './templates/mce-mobile-data-views.json',
  './templates/mcn-consent-data-model.json',
  './templates/mcn-email-data-mapping.json',
  './templates/mcn-push-data-mapping.json',
  './templates/mcn-sms-data-mapping.json',
  // Official shape-pack catalogs (P2) — like templates/*.json: no `?v=`, the versioned cache name
  // busts them on every bump. Add a line here per new shapes/*.json.
  './shapes/mce-data-views.json',
  './shapes/mcn-data-model-objects.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    // cache:'reload' - fetch from the NETWORK, not the HTTP / CDN cache. The unversioned entries (./, index.html, the
    // templates and shape packs) could otherwise be answered by a stale HTTP-cached copy, pinned cache-first until the
    // next release: an old index.html requesting the previous ?v= modules, after activate deleted their cache
    // (audit 2026-09-23).
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS.map((u) => new Request(u, { cache: 'reload' }))))
      // Activate immediately on first install — no need to wait for tabs to close.
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('diagramforce-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only handle GETs.  POST etc. are passed through.
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Cache same-origin only.  Cross-origin requests bypass the cache layer
  // entirely so we never store opaque responses.
  if (url.origin !== self.location.origin) return;

  // A NAVIGATION's query never changes the page: `?state=` (Drive Open with), `?fbclid=`, utm tags. Matching it
  // exactly missed the precached shell, stored one more copy of index.html per unique URL (Drive's carries file and
  // user ids) and answered a plain 504 offline. Navigations ignore the query and are never stored under one;
  // subresources keep the exact match their `?v=` key needs (limits/gotchas-storage-tabs.md 3.2).
  const isNav = req.mode === 'navigate';

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, isNav ? { ignoreSearch: true } : undefined);
    if (cached) return cached;

    try {
      const response = await fetch(req);
      // Only cache successful, non-opaque responses.
      if (response && response.ok && response.type !== 'opaque' && !(isNav && url.search)) {
        // Clone before consuming — Response bodies are single-use.
        cache.put(req, response.clone()).catch(() => { /* quota errors are non-fatal */ });
      }
      return response;
    } catch (err) {
      // Offline + nothing in cache → return a 504 so the page surfaces a real
      // network error instead of hanging.
      return new Response('Offline and not cached', { status: 504, statusText: 'Gateway Timeout' });
    }
  })());
});
