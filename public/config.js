// DropBeam runtime config (edit before building the APK / self-hosting).
// API_BASE: leave '' on the web (same origin).
// In the APK, set this to your deployed site, e.g. 'https://dropbeam.vercel.app',
// so the app can reach the signaling API. SITE_URL does the same for QR invite links.
window.DROPBEAM_CONFIG = {
  API_BASE: '',
  SITE_URL: '',
};
