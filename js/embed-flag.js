// embed-flag.js - whether this page is the read-only EMBED (1.28.0): `?embed` in the address, read ONCE at module load.
// Its own tiny module so the boot (app.js), the session store and the share-link loader can all ask without importing
// each other. Read once because loadFromURL would otherwise strip the address an embed needs to survive a reload.
export const EMBED = (() => {
  try { return new URLSearchParams(location.search).has('embed'); } catch { return false; }
})();
