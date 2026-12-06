/**
 * Legacy direct client upload stub — PERMANENTLY DISABLED for Shield v3 FORTRESS.
 *
 * Security rule: NEVER put Google Apps Script URLs or Drive API keys in client
 * bundles (`EXPO_PUBLIC_*`). All uploads & deletes MUST go through the
 * authenticated Supabase Edge Function `drive-proxy` via `src/lib/drive.ts`.
 */
export async function uploadToDrive() {
  throw new Error(
    'Direct client Google Drive uploads are disabled for security. Use src/lib/drive.ts (Supabase Edge Function drive-proxy) instead.',
  );
}
