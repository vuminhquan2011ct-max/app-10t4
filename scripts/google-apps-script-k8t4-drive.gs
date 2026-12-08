/**
 * Google Apps Script Web App — Cổng lưu trữ Google Drive `K8T4_app` + Google Sheets (Excel)
 * Phiên bản Shield v3 FORTRESS (Zero Direct Client Access · HMAC-SHA256 Signed Proxy Only).
 *
 * Bảo mật đa lớp:
 * 1. Đọc bí mật từ `PropertiesService.getScriptProperties()` (`DRIVE_API_KEY`, `DRIVE_HMAC_SECRET`)
 *    — KHÔNG lưu khóa cứng trong mã nguồn, TỪ CHỐI NGAY khóa cũ đã lộ (`K8T4_SUPER_SECRET_KEY_2026`).
 * 2. Bắt buộc chữ ký **HMAC-SHA256** (`proxySignature`) từ Supabase Edge Function `drive-proxy`
 *    kèm `proxyTimestampMs` (cửa sổ ±90 giây) và `proxyNonce` lưu trong `CacheService` (180s chống phát lại).
 * 3. KHÔNG BAO GIỜ tin `actorRole` / `uploaderRole` từ người gọi trực tiếp: toàn bộ
 *    `action | proxyTimestampMs | proxyNonce | actorUid | actorRole | category | target | contentSeal`
 *    đều nằm trong chuỗi ký HMAC-SHA256 chỉ máy chủ `drive-proxy` mới tạo được sau khi đã qua
 *    Shield v3 4D Quarantine + JWT + RBAC!
 * 4. Kiểm tra Magic-Byte nhị phân (chặn EXE/ELF/Mach-O/Shell/HTML/SVG/PHP giả mạo ảnh),
 *    khoá cứng `CONFIG.FOLDER_ID`, kiểm tra thư mục cha đệ quy khi xoá và chống Formula Injection.
 *
 * Cách cài đặt & xoay khóa mới (BẮT BUỘC sau khi đã lộ khóa cũ):
 * 1. Mở https://script.google.com -> dự án Apps Script gắn với thư mục `K8T4_app`
 * 2. Vào **Project Settings -> Script Properties -> Add script property**:
 *    - `DRIVE_API_KEY`     = <chuỗi ngẫu nhiên >= 32 ký tự mới, khớp Supabase Secret `DRIVE_API_KEY`>
 *    - `DRIVE_HMAC_SECRET` = <chuỗi ngẫu nhiên >= 32 ký tự mới, khớp Supabase Secret `DRIVE_HMAC_SECRET`>
 * 3. (Khuyên dùng để xoá vĩnh viễn không qua Thùng rác Google Drive):
 *    Trong thanh bên trái Apps Script chọn **Services (+)** -> thêm **Drive API** (v2 hoặc v3).
 *    Nếu chưa bật, script vẫn tự động đưa vào Thùng rác hoặc gỡ hẳn khỏi thư mục chia sẻ `K8T4_app`.
 * 4. Dán toàn bộ nội dung file này -> bấm **Deploy -> Manage deployments -> Edit -> New version -> Deploy**
 *    *(Execute as: Me | Who has access: Anyone)* — đồng thời có thể tạo Deployment mới để đổi URL mới hoàn toàn!
 */

const CONFIG = {
  // ID thư mục K8T4_app trên Google Drive (khoá cứng phía server — bỏ qua mọi folderId từ request)
  FOLDER_ID: '1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D',
  FOLDER_NAME: 'K8T4_app',
  // Thư mục con riêng cho ảnh Thời khóa biểu lớp (mọi thành viên đã xác thực của lớp đều được đăng/cập nhật)
  TIMETABLE_SUBFOLDER_NAME: 'ThoiKhoaBieu_Lop',
  // Thư mục sao lưu dữ liệu lớp (LUÔN PRIVATE, chỉ GVCN được tải lên, không chia sẻ link công khai)
  BACKUP_SUBFOLDER_NAME: 'SaoLuu_DuLieu_Lop',
  // Tuỳ chọn: ID Google Sheet ("Excel online"). Để trống '' nếu Apps Script đã gắn trực tiếp trong Google Sheet.
  SPREADSHEET_ID: '',
  // Tên trang tính mặc định để ghi log upload (nếu chưa có sẽ tự dùng trang đầu tiên)
  LOG_SHEET_NAME: 'DanhSach_Anh_File',
  // Bật chia sẻ "Bất kỳ ai có liên kết đều XEM được" cho tệp media công khai (tuyệt đối KHÔNG áp dụng cho root K8T4_app hay SaoLuu_DuLieu_Lop)
  SHARE_ANYONE_VIEW: true,
  // Giới hạn dung lượng tối đa cho mỗi tệp tải lên trực tiếp qua proxy (12 MB)
  MAX_UPLOAD_BYTES: 12 * 1024 * 1024,
  // Độ sâu tối đa khi kiểm tra thư mục cha trên Google Drive (chống xoá tệp ngoài K8T4_app)
  MAX_PARENT_WALK_DEPTH: 6,
  // Cửa sổ hợp lệ của chữ ký thời gian từ Supabase `drive-proxy` (±90 giây)
  MAX_SIGNATURE_SKEW_MS: 90 * 1000,
  // Thời gian ghi nhớ Nonce chống tấn công phát lại (180 giây)
  NONCE_CACHE_TTL_SEC: 180,
};

const COMPROMISED_KEYS = {
  K8T4_SUPER_SECRET_KEY_2026: true,
  THAY_BANG_EXPO_PUBLIC_DRIVE_API_KEY_CUA_BAN: true,
  'your-drive-secret-key': true,
};

const ALLOWED_TIMETABLE_IMAGE_EXTENSIONS = {
  jpg: true,
  jpeg: true,
  png: true,
  webp: true,
  gif: true,
  bmp: true,
  heic: true,
  heif: true,
  avif: true,
};

const ALLOWED_TIMETABLE_IMAGE_MIMES = {
  'image/jpeg': true,
  'image/jpg': true,
  'image/png': true,
  'image/webp': true,
  'image/gif': true,
  'image/bmp': true,
  'image/heic': true,
  'image/heif': true,
  'image/avif': true,
};

const VALID_DRIVE_FILE_ID_REGEX = /^[A-Za-z0-9_-]{15,120}$/;
const VALID_NONCE_REGEX = /^[0-9a-f]{16,64}$/i;
const VALID_HEX64_REGEX = /^[0-9a-f]{64}$/i;

const BLOCKED_EXTENSIONS = {
  html: true,
  htm: true,
  svg: true,
  js: true,
  mjs: true,
  exe: true,
  bat: true,
  cmd: true,
  sh: true,
  msi: true,
  scr: true,
  vbs: true,
  ps1: true,
  php: true,
  phtml: true,
  hta: true,
  apk: true,
  xml: true,
};

const BLOCKED_MIME_TYPES = {
  'text/html': true,
  'application/xhtml+xml': true,
  'image/svg+xml': true,
  'application/javascript': true,
  'text/javascript': true,
  'application/ecmascript': true,
  'application/x-javascript': true,
  'application/x-msdownload': true,
  'application/x-msdos-program': true,
  'application/x-sh': true,
  'application/x-bat': true,
  'application/x-powershell': true,
  'application/x-httpd-php': true,
  'text/x-php': true,
  'application/xml': true,
  'text/xml': true,
  'application/vnd.android.package-archive': true,
};

const FORMULA_INJECTION_REGEX = /^[\s]*[=+\-@\t\r]/;

function gasBytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    let b = bytes[i];
    if (b < 0) b += 256;
    const h = b.toString(16);
    out += h.length === 1 ? '0' + h : h;
  }
  return out;
}

function sha256HexGas(text) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(text || ''),
    Utilities.Charset.UTF_8,
  );
  return gasBytesToHex(digest);
}

function hmacSha256HexGas(secret, payload) {
  const sig = Utilities.computeHmacSha256Signature(
    String(payload || ''),
    String(secret || ''),
    Utilities.Charset.UTF_8,
  );
  return gasBytesToHex(sig);
}

function getScriptSecrets() {
  const props = PropertiesService.getScriptProperties();
  const apiKey = String(props.getProperty('DRIVE_API_KEY') || '').trim();
  const hmacSecret = String(props.getProperty('DRIVE_HMAC_SECRET') || '').trim() || apiKey;
  return { apiKey: apiKey, hmacSecret: hmacSecret };
}

function isSecretUsable(secret) {
  return Boolean(secret && secret.length >= 20 && !COMPROMISED_KEYS[secret]);
}

function sanitizeSheetCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const str = String(value);
  if (FORMULA_INJECTION_REGEX.test(str)) {
    return "'" + str;
  }
  return str;
}

function sanitizeFileName(rawName) {
  const cleaned = String(rawName || '')
    .replace(/[\u0000-\u001F\u007F/\\]/g, '_')
    .trim();
  return cleaned || 'file_' + Date.now();
}

function extractFileExtension(fileName) {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

function isBlockedUploadType(fileName, mimeType) {
  const ext = extractFileExtension(fileName);
  if (ext && BLOCKED_EXTENSIONS[ext]) {
    return true;
  }
  const normalizedMime = String(mimeType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (normalizedMime && BLOCKED_MIME_TYPES[normalizedMime]) {
    return true;
  }
  return false;
}

function verifyUploadedMagicBytes(bytes) {
  if (!bytes || bytes.length < 2) return { safe: true };
  const b0 = bytes[0] < 0 ? bytes[0] + 256 : bytes[0];
  const b1 = bytes[1] < 0 ? bytes[1] + 256 : bytes[1];
  const b2 = bytes.length > 2 ? (bytes[2] < 0 ? bytes[2] + 256 : bytes[2]) : 0;
  const b3 = bytes.length > 3 ? (bytes[3] < 0 ? bytes[3] + 256 : bytes[3]) : 0;

  if (b0 === 0x4d && b1 === 0x5a) return { safe: false, reason: 'disguised_pe_executable' };
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) {
    return { safe: false, reason: 'disguised_elf_binary' };
  }
  if (
    (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xce || b3 === 0xcf)) ||
    (b0 === 0xcf && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
    (b0 === 0xce && b1 === 0xfa && b2 === 0xed && b3 === 0xfe)
  ) {
    return { safe: false, reason: 'disguised_macho_binary' };
  }
  if (b0 === 0x23 && b1 === 0x21) return { safe: false, reason: 'disguised_shell_script' };

  const isKnownSafeBinaryHeader =
    (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) || // JPEG
    (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) || // PNG
    (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) || // GIF
    (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) || // PDF
    (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04); // ZIP / Office

  if (!isKnownSafeBinaryHeader) {
    const headLen = Math.min(bytes.length, 2048);
    let headStr = '';
    for (let i = 0; i < headLen; i += 1) {
      const ch = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
      headStr += String.fromCharCode(ch);
    }
    const cleanHead = headStr.replace(/^\uFEFF/, '');
    if (/(?:<!doctype\s+html|<html\b|<script\b|<svg\b|<\?php\b|<\?=\s)/i.test(cleanHead)) {
      return { safe: false, reason: 'disguised_html_svg_or_php' };
    }
  }
  return { safe: true };
}

function isAllowedTimetableImage(fileName, mimeType) {
  const ext = extractFileExtension(fileName);
  const normalizedMime = String(mimeType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (ext && !ALLOWED_TIMETABLE_IMAGE_EXTENSIONS[ext]) {
    return false;
  }
  if (normalizedMime && ALLOWED_TIMETABLE_IMAGE_MIMES[normalizedMime]) {
    return true;
  }
  return Boolean(ext && ALLOWED_TIMETABLE_IMAGE_EXTENSIONS[ext]);
}

function isAuthorizedTimetableRole(rawRole) {
  const normalized = String(rawRole || '').trim().toLowerCase();
  return (
    normalized === 'teacher' ||
    normalized === 'subject_teacher' ||
    normalized === 'editor' ||
    normalized === 'student'
  );
}

function timingSafeEqualStrings(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  const maxLen = Math.max(sa.length, sb.length);
  let diff = sa.length ^ sb.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < sa.length ? sa.charCodeAt(i) : 0;
    const cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function computeContentSealGas(rawBase64) {
  const clean = String(rawBase64 || '').trim();
  const head = clean.slice(0, 4096);
  const tail = clean.length > 4096 ? clean.slice(clean.length - 4096) : clean;
  return clean.length + ':' + sha256HexGas(head + '|' + tail);
}

/**
 * Cryptographically verifies that the incoming request was signed by Supabase
 * Edge Function `drive-proxy` (HMAC-SHA256 + ±90s timestamp + anti-replay nonce).
 * Guarantees callers CANNOT call Apps Script directly and CANNOT forge `actorRole`.
 */
function verifySignedProxyEnvelope(data, action, secrets) {
  const ts = Number(data.proxyTimestampMs);
  const nonce = String(data.proxyNonce || '').trim().toLowerCase();
  const sig = String(data.proxySignature || '').trim().toLowerCase();
  const actorUid = String(data.actorUid || data.uploaderAuthUid || '').trim();
  const actorRole = String(data.actorRole || data.uploaderRole || '').trim().toLowerCase();
  const category = String(data.category || '').trim().toLowerCase();

  if (!isFinite(ts) || Math.abs(Date.now() - ts) > CONFIG.MAX_SIGNATURE_SKEW_MS) {
    return { ok: false, error: 'Chữ ký yêu cầu đã hết hạn hoặc lệch đồng hồ quá ±90 giây.' };
  }
  if (!VALID_NONCE_REGEX.test(nonce) || !VALID_HEX64_REGEX.test(sig) || !actorUid) {
    return { ok: false, error: 'Thiếu chữ ký bảo mật HMAC-SHA256 từ cổng drive-proxy.' };
  }

  let target = '';
  const parts = ['v3', action, String(ts), nonce, actorUid, actorRole, category];
  if (action === 'upload') {
    target = sanitizeFileName(data.fileName);
    const actualSeal = computeContentSealGas(data.fileBase64);
    parts.push(target, actualSeal);
  } else if (action === 'delete') {
    target = normalizeValidDriveFileId(data.fileId, data.fileUrl);
    if (!target) {
      return { ok: false, error: 'Thiếu hoặc mã Drive fileId không hợp lệ.' };
    }
    parts.push(target);
  } else {
    return { ok: false, error: 'Hành động không được hỗ trợ.' };
  }

  const expectedSig = hmacSha256HexGas(secrets.hmacSecret, parts.join('|'));
  if (!timingSafeEqualStrings(sig, expectedSig)) {
    return { ok: false, error: 'Chữ ký HMAC-SHA256 không hợp lệ (từ chối truy cập trực tiếp).' };
  }

  // Anti-replay Nonce check using ScriptCache (180s window > 2x ±90s skew)
  try {
    const cache = CacheService.getScriptCache();
    const cacheKey = 'c10t4_nonce_' + nonce;
    if (cache.get(cacheKey)) {
      return { ok: false, error: 'Phát hiện phát lại yêu cầu cũ (Replay Attack bị chặn).' };
    }
    cache.put(cacheKey, '1', CONFIG.NONCE_CACHE_TTL_SEC);
  } catch (err) {
    // Non-fatal if cache service temporarily unavailable; timestamp skew still protects window
  }

  return {
    ok: true,
    verifiedActorUid: actorUid,
    verifiedActorRole: actorRole,
    verifiedCategory: category,
    verifiedTarget: target,
  };
}

function normalizeValidDriveFileId(rawFileId, rawFileUrl) {
  const direct = rawFileId ? String(rawFileId).trim() : '';
  const candidate = direct || extractDriveFileIdFromUrl(rawFileUrl);
  return VALID_DRIVE_FILE_ID_REGEX.test(candidate) ? candidate : '';
}

function isFileInsideRootFolder(file, rootFolderId, maxDepth) {
  if (!file || !rootFolderId) return false;
  const limit = typeof maxDepth === 'number' && maxDepth > 0 ? maxDepth : 6;
  const visited = {};
  const queue = [];

  const directParents = file.getParents();
  while (directParents.hasNext()) {
    queue.push({ folder: directParents.next(), depth: 1 });
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const folder = current.folder;
    const folderId = folder.getId();
    if (folderId === rootFolderId) return true;
    if (visited[folderId]) continue;
    visited[folderId] = true;

    if (current.depth >= limit) continue;

    const parents = folder.getParents();
    while (parents.hasNext()) {
      const parentFolder = parents.next();
      const parentId = parentFolder.getId();
      if (parentId === rootFolderId) return true;
      if (!visited[parentId]) {
        queue.push({ folder: parentFolder, depth: current.depth + 1 });
      }
    }
  }

  return false;
}

function isFileInsideTimetableSubfolder(file, rootFolderId, timetableSubName) {
  if (!file || !rootFolderId || !timetableSubName) return false;
  const targetName = String(timetableSubName).trim();
  const directParents = file.getParents();
  while (directParents.hasNext()) {
    const parent = directParents.next();
    if (parent.getName() === targetName) {
      const grandParents = parent.getParents();
      while (grandParents.hasNext()) {
        if (grandParents.next().getId() === rootFolderId) {
          return true;
        }
      }
    }
  }
  return false;
}

function lockItemPrivate(item) {
  if (!item) return;
  try {
    item.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  } catch (err) {
    // Ignore if domain policy restricts sharing changes
  }
  try {
    item.setShareableByEditors(false);
  } catch (err) {
    // Ignore if unsupported
  }
}

function lockItemViewOnly(item) {
  if (!item) return;
  try {
    if (CONFIG.SHARE_ANYONE_VIEW) {
      item.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    }
  } catch (err) {
    // Ignore if domain policy restricts link sharing
  }
  try {
    item.setShareableByEditors(false);
  } catch (err) {
    // Ignore if unsupported
  }
}

function lockDriveFolderPermissions() {
  const rootFolder = DriveApp.getFolderById(CONFIG.FOLDER_ID);
  // Keep root `K8T4_app` strictly PRIVATE so external visitors cannot enumerate subfolders/backups.
  lockItemPrivate(rootFolder);

  // Keep `SaoLuu_DuLieu_Lop` and every backup file strictly PRIVATE (GVCN-only).
  const backupFolder = getOrCreateSubfolder(rootFolder, CONFIG.BACKUP_SUBFOLDER_NAME);
  lockItemPrivate(backupFolder);
  const backupFiles = backupFolder.getFiles();
  while (backupFiles.hasNext()) {
    lockItemPrivate(backupFiles.next());
  }

  const timetableFolder = getOrCreateSubfolder(rootFolder, CONFIG.TIMETABLE_SUBFOLDER_NAME);
  lockItemViewOnly(timetableFolder);
  const files = timetableFolder.getFiles();
  while (files.hasNext()) {
    lockItemViewOnly(files.next());
  }
  return {
    ok: true,
    rootFolder: rootFolder.getName(),
    backupFolder: backupFolder.getName(),
    timetableFolder: timetableFolder.getName(),
    sharing: 'root+backup=PRIVATE, timetable=ANYONE_WITH_LINK:VIEW (shareableByEditors=false)',
  };
}

function isFolderInsideRoot(folder, rootFolderId, maxDepth) {
  if (!folder || !rootFolderId) return false;
  if (folder.getId() === rootFolderId) return true;
  const limit = typeof maxDepth === 'number' && maxDepth > 0 ? maxDepth : 6;
  const visited = {};
  const queue = [{ folder: folder, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift();
    const folderId = current.folder.getId();
    if (folderId === rootFolderId) return true;
    if (visited[folderId]) continue;
    visited[folderId] = true;

    if (current.depth >= limit) continue;

    const parents = current.folder.getParents();
    while (parents.hasNext()) {
      const parentFolder = parents.next();
      const parentId = parentFolder.getId();
      if (parentId === rootFolderId) return true;
      if (!visited[parentId]) {
        queue.push({ folder: parentFolder, depth: current.depth + 1 });
      }
    }
  }

  return false;
}

function tryHardDeleteWithDriveApi(fileId) {
  if (typeof Drive === 'undefined' || !Drive || !Drive.Files) {
    return { ok: false, error: 'advanced_drive_api_not_enabled' };
  }

  // Advanced Drive API v2 exposes `Drive.Files.remove(fileId)`; v3 exposes `Drive.Files.delete(fileId)`.
  if (typeof Drive.Files.remove === 'function') {
    try {
      Drive.Files.remove(fileId, { supportsAllDrives: true });
      return { ok: true, method: 'Drive.Files.remove' };
    } catch (err1) {
      try {
        Drive.Files.remove(fileId);
        return { ok: true, method: 'Drive.Files.remove' };
      } catch (err2) {
        // Fall through to v3 delete or DriveApp fallback
      }
    }
  }

  if (typeof Drive.Files.delete === 'function') {
    try {
      Drive.Files.delete(fileId, { supportsAllDrives: true });
      return { ok: true, method: 'Drive.Files.delete' };
    } catch (err3) {
      try {
        Drive.Files.delete(fileId);
        return { ok: true, method: 'Drive.Files.delete' };
      } catch (err4) {
        return {
          ok: false,
          error: err4 && err4.message ? String(err4.message) : String(err4),
        };
      }
    }
  }

  return { ok: false, error: 'drive_files_delete_method_unavailable' };
}

/**
 * Cleanly wipes a file from Google Drive `K8T4_app` using 3 escalating strategies:
 * 1. Permanent hard-delete via Advanced Drive API (`Drive.Files.remove` v2 / `Drive.Files.delete` v3).
 * 2. Standard Drive Trash (`file.setTrashed(true)`).
 * 3. Shared-folder detach (`parent.removeFile(file)` for every parent folder inside `K8T4_app` +
 *    private sharing lockdown) when `K8T4_app` is shared from another owner so `setTrashed(true)`
 *    throws Access Denied on legacy files owned by another Google account.
 */
function purgeDriveFileCleanly(file, rootFolderId) {
  const fileId = file.getId();
  let permanentlyDeleted = false;
  let trashed = false;
  let removedFromFolder = false;
  const errors = [];

  // Snapshot all parent folders inside `K8T4_app` BEFORE mutating the file
  const rootScopedParents = [];
  try {
    const parentsIter = file.getParents();
    while (parentsIter.hasNext()) {
      const parent = parentsIter.next();
      if (isFolderInsideRoot(parent, rootFolderId, CONFIG.MAX_PARENT_WALK_DEPTH)) {
        rootScopedParents.push(parent);
      }
    }
  } catch (err) {
    errors.push('getParents: ' + (err && err.message ? err.message : String(err)));
  }

  // Step 1: Permanent hard-delete via Advanced Drive API (bypasses Google Drive Trash)
  const hardRes = tryHardDeleteWithDriveApi(fileId);
  if (hardRes.ok) {
    permanentlyDeleted = true;
    return {
      deleted: true,
      permanentlyDeleted: true,
      trashed: false,
      removedFromFolder: false,
      errors: errors,
    };
  }
  if (hardRes.error && hardRes.error !== 'advanced_drive_api_not_enabled') {
    errors.push('hardDelete: ' + hardRes.error);
  }

  // Step 2: Standard Drive Trash (`file.setTrashed(true)`)
  try {
    if (file.isTrashed()) {
      trashed = true;
    } else {
      file.setTrashed(true);
      trashed = file.isTrashed();
    }
  } catch (err) {
    errors.push('setTrashed: ' + (err && err.message ? err.message : String(err)));
  }

  // Step 3: Shared-folder fallback (`parent.removeFile(file)` + revoke link sharing where permitted)
  if (!trashed) {
    for (let i = 0; i < rootScopedParents.length; i += 1) {
      const parentFolder = rootScopedParents[i];
      try {
        parentFolder.removeFile(file);
        removedFromFolder = true;
      } catch (err) {
        errors.push(
          'removeFile(' +
            parentFolder.getName() +
            '): ' +
            (err && err.message ? err.message : String(err)),
        );
        if (
          typeof Drive !== 'undefined' &&
          Drive &&
          Drive.Files &&
          typeof Drive.Files.update === 'function'
        ) {
          try {
            Drive.Files.update({}, fileId, null, {
              removeParents: parentFolder.getId(),
              supportsAllDrives: true,
            });
            removedFromFolder = true;
          } catch (apiErr) {
            errors.push(
              'driveUpdateRemoveParent: ' +
                (apiErr && apiErr.message ? apiErr.message : String(apiErr)),
            );
          }
        }
      }
    }

    try {
      file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    } catch (err) {
      // Non-fatal: non-owners may not have permission to change sharing settings
    }
  }

  return {
    deleted: permanentlyDeleted || trashed || removedFromFolder,
    permanentlyDeleted: permanentlyDeleted,
    trashed: trashed,
    removedFromFolder: removedFromFolder,
    errors: errors,
  };
}

function trashOlderTimetableFiles(timetableFolder, keepFileId) {
  let cleanedCount = 0;
  try {
    const files = timetableFolder.getFiles();
    while (files.hasNext()) {
      const existing = files.next();
      try {
        const existingId = existing.getId();
        if (existingId === keepFileId) continue;

        let existingUrl = '';
        try {
          existingUrl = existing.getUrl();
        } catch (urlErr) {
          existingUrl = '';
        }

        const purgeRes = purgeDriveFileCleanly(existing, CONFIG.FOLDER_ID);
        if (purgeRes.deleted) {
          cleanedCount += 1;
        } else {
          // Direct shared-folder fallback so replacing an older TKB owned by another account never fails
          try {
            timetableFolder.removeFile(existing);
            cleanedCount += 1;
          } catch (removeErr) {
            // Non-fatal
          }
        }

        try {
          removeMatchingRowsFromSheets(existingId, existingUrl);
        } catch (sheetErr) {
          // Non-fatal
        }
      } catch (fileErr) {
        // Isolate per-file errors so one locked file never blocks cleaning others
      }
    }
  } catch (err) {
    // Non-fatal
  }
  return cleanedCount;
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

/** Minimal health check — leaks ZERO folder IDs, versions, or internal config to scanners. */
function doGet() {
  return jsonResponse({
    ok: true,
    status: 'online',
    authMode: 'hmac-sha256-proxy-only',
  });
}

function getOrCreateSubfolder(parentFolder, subName) {
  const iter = parentFolder.getFoldersByName(subName);
  if (iter.hasNext()) return iter.next();
  return parentFolder.createFolder(subName);
}

function resolveSubfolderName(uploaderRole, category) {
  if (category === 'backup') return 'SaoLuu_DuLieu_Lop';
  if (category === 'timetable') return CONFIG.TIMETABLE_SUBFOLDER_NAME;
  if (uploaderRole === 'teacher' || uploaderRole === 'subject_teacher') {
    return 'ThayCo_TaiLen';
  }
  if (uploaderRole === 'student' || uploaderRole === 'editor') {
    return 'HocSinh_TaiLen';
  }
  return '';
}

function resolveSpreadsheet() {
  try {
    if (CONFIG.SPREADSHEET_ID && String(CONFIG.SPREADSHEET_ID).trim()) {
      return SpreadsheetApp.openById(String(CONFIG.SPREADSHEET_ID).trim());
    }
    return SpreadsheetApp.getActiveSpreadsheet();
  } catch (err) {
    return null;
  }
}

function appendUploadRowToSheet(fileInfo, data, verifiedRole) {
  let lock = null;
  try {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      return;
    }

    const ss = resolveSpreadsheet();
    if (!ss) return;

    let sheet = CONFIG.LOG_SHEET_NAME ? ss.getSheetByName(CONFIG.LOG_SHEET_NAME) : null;
    if (!sheet) {
      sheet = ss.getSheets()[0] || ss.insertSheet(CONFIG.LOG_SHEET_NAME || 'DanhSach_Anh_File');
    }

    if (sheet.getLastRow() === 0) {
      sheet.appendRow([
        'Thời gian',
        'Mã Drive (fileId)',
        'Tên tệp',
        'Loại MIME',
        'Dung lượng (bytes)',
        'Người đăng',
        'Vai trò',
        'Danh mục',
        'Liên kết Drive',
      ]);
    }

    sheet.appendRow([
      sanitizeSheetCell(fileInfo.createdAt || new Date().toISOString()),
      sanitizeSheetCell(fileInfo.id || ''),
      sanitizeSheetCell(fileInfo.name || ''),
      sanitizeSheetCell(fileInfo.mimeType || ''),
      typeof fileInfo.size === 'number' && isFinite(fileInfo.size) ? fileInfo.size : 0,
      sanitizeSheetCell(data.uploaderName || ''),
      sanitizeSheetCell(verifiedRole || ''),
      sanitizeSheetCell(data.category || ''),
      sanitizeSheetCell(fileInfo.url || ''),
    ]);
  } catch (err) {
    // Upload to Drive must never fail if Spreadsheet logging is unavailable.
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (releaseErr) {
        // Non-fatal
      }
    }
  }
}

function extractDriveFileIdFromUrl(rawUrl) {
  const input = rawUrl ? String(rawUrl).trim() : '';
  if (!input) return '';
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{15,120})/,
    /\/document\/d\/([a-zA-Z0-9_-]{15,120})/,
    /\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,120})/,
    /\/presentation\/d\/([a-zA-Z0-9_-]{15,120})/,
    /lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,120})/i,
    /[?&]id=([a-zA-Z0-9_-]{15,120})/,
    /\/d\/([a-zA-Z0-9_-]{15,120})/,
  ];
  for (let i = 0; i < patterns.length; i += 1) {
    const m = input.match(patterns[i]);
    if (m && m[1]) return m[1];
  }
  return VALID_DRIVE_FILE_ID_REGEX.test(input) ? input : '';
}

function removeMatchingRowsFromSheets(fileId, fileUrl) {
  let lock = null;
  try {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      return 0;
    }

    const ss = resolveSpreadsheet();
    if (!ss) return 0;

    const targetId = normalizeValidDriveFileId(fileId, fileUrl);
    if (!targetId) return 0;

    const exactIdTokenRegex = new RegExp('(?:^|[^A-Za-z0-9_-])' + targetId + '(?:$|[^A-Za-z0-9_-])');

    let removedCount = 0;
    const sheets = ss.getSheets();

    for (let s = 0; s < sheets.length; s += 1) {
      const sheet = sheets[s];
      const lastRow = sheet.getLastRow();
      const lastCol = sheet.getLastColumn();
      if (lastRow <= 1 || lastCol <= 0) continue;

      const values = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
      for (let r = values.length - 1; r >= 1; r -= 1) {
        const row = values[r];
        let matched = false;
        for (let c = 0; c < row.length; c += 1) {
          const cell = String(row[c] || '').trim();
          if (!cell) continue;
          if (
            cell === targetId ||
            extractDriveFileIdFromUrl(cell) === targetId ||
            exactIdTokenRegex.test(cell)
          ) {
            matched = true;
            break;
          }
        }
        if (matched) {
          sheet.deleteRow(r + 1);
          removedCount += 1;
        }
      }
    }

    return removedCount;
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (releaseErr) {
        // Non-fatal
      }
    }
  }
}

function handleDeleteFile(data, verified) {
  const fileUrl = data.fileUrl ? String(data.fileUrl).trim() : '';
  const fileId = verified.verifiedTarget;
  const deleteCategory = verified.verifiedCategory;
  // Strictly use HMAC-verified role signed by Supabase `drive-proxy` (NEVER untrusted client role!)
  const deleteActorRole = verified.verifiedActorRole;

  if (deleteCategory === 'timetable' && !isAuthorizedTimetableRole(deleteActorRole)) {
    return jsonResponse({
      ok: false,
      status: 'error',
      deleted: false,
      error: 'Forbidden: invalid signed actor role for timetable delete',
      message: 'Từ chối xoá: vai trò xác thực khi xoá ảnh Thời khóa biểu không hợp lệ.',
    });
  }

  let file = null;
  try {
    file = DriveApp.getFileById(fileId);
  } catch (err) {
    file = null;
  }

  // File already permanently deleted / not found in Google Drive -> clean Sheet logs & report alreadyGone
  if (!file) {
    let removedSheetRows = 0;
    try {
      removedSheetRows = removeMatchingRowsFromSheets(fileId, fileUrl);
    } catch (err) {
      removedSheetRows = 0;
    }

    return jsonResponse({
      ok: true,
      status: 'success',
      deleted: true,
      alreadyGone: true,
      permanentlyDeleted: false,
      trashed: false,
      removedFromFolder: false,
      trashedDrive: true,
      removedSheetRows: removedSheetRows,
      fileId: fileId,
    });
  }

  let wasAlreadyTrashed = false;
  try {
    wasAlreadyTrashed = file.isTrashed();
  } catch (err) {
    wasAlreadyTrashed = false;
  }

  let resolvedFileUrl = fileUrl;
  try {
    if (!resolvedFileUrl) resolvedFileUrl = file.getUrl();
  } catch (err) {
    // Non-fatal
  }

  const insideRoot = isFileInsideRootFolder(file, CONFIG.FOLDER_ID, CONFIG.MAX_PARENT_WALK_DEPTH);
  if (!insideRoot) {
    // If file was already trashed and detached from `K8T4_app`, treat cleanly as alreadyGone
    // without touching any file outside `K8T4_app`.
    if (wasAlreadyTrashed) {
      let removedSheetRows = 0;
      try {
        removedSheetRows = removeMatchingRowsFromSheets(fileId, resolvedFileUrl);
      } catch (err) {
        removedSheetRows = 0;
      }
      return jsonResponse({
        ok: true,
        status: 'success',
        deleted: true,
        alreadyGone: true,
        permanentlyDeleted: false,
        trashed: true,
        removedFromFolder: false,
        trashedDrive: true,
        removedSheetRows: removedSheetRows,
        fileId: fileId,
      });
    }

    return jsonResponse({
      ok: false,
      status: 'error',
      deleted: false,
      error: 'Forbidden: file is outside K8T4_app folder',
      message: 'Từ chối xoá: tệp không nằm trong thư mục K8T4_app.',
    });
  }

  if (
    isFileInsideTimetableSubfolder(file, CONFIG.FOLDER_ID, CONFIG.TIMETABLE_SUBFOLDER_NAME) &&
    !isAuthorizedTimetableRole(deleteActorRole)
  ) {
    return jsonResponse({
      ok: false,
      status: 'error',
      deleted: false,
      error: 'Forbidden: invalid signed actor role for timetable file',
      message: 'Từ chối xoá: vai trò xác thực khi xoá ảnh Thời khóa biểu trên Drive không hợp lệ.',
    });
  }

  const purgeRes = purgeDriveFileCleanly(file, CONFIG.FOLDER_ID);
  if (!purgeRes.deleted) {
    return jsonResponse({
      ok: false,
      status: 'error',
      deleted: false,
      alreadyGone: false,
      permanentlyDeleted: false,
      trashed: false,
      removedFromFolder: false,
      trashedDrive: false,
      fileId: fileId,
      error: 'drive_delete_failed',
      message:
        'Không thể xoá tệp khỏi Google Drive K8T4_app (hãy kiểm tra quyền chỉnh sửa thư mục hoặc bật Drive API nâng cao trong Apps Script).' +
        (purgeRes.errors.length > 0 ? ' Chi tiết: ' + purgeRes.errors.join(' | ') : ''),
    });
  }

  let removedSheetRows = 0;
  try {
    removedSheetRows = removeMatchingRowsFromSheets(fileId, resolvedFileUrl);
  } catch (err) {
    removedSheetRows = 0;
  }

  return jsonResponse({
    ok: true,
    status: 'success',
    deleted: true,
    alreadyGone: Boolean(wasAlreadyTrashed && !purgeRes.permanentlyDeleted),
    permanentlyDeleted: purgeRes.permanentlyDeleted,
    trashed: purgeRes.trashed,
    removedFromFolder: purgeRes.removedFromFolder,
    trashedDrive: true,
    removedSheetRows: removedSheetRows,
    fileId: fileId,
  });
}

function handleDelete(data, verified) {
  return handleDeleteFile(data, verified);
}

function handleUpload(data, verified) {
  if (!data.fileName || !data.fileBase64) {
    return jsonResponse({ status: 'error', message: 'Thiếu tên tệp hoặc dữ liệu fileBase64.' });
  }

  const safeFileName = verified.verifiedTarget;
  const mimeType =
    String(data.mimeType || 'application/octet-stream').trim() || 'application/octet-stream';

  if (isBlockedUploadType(safeFileName, mimeType)) {
    return jsonResponse({
      status: 'error',
      error: 'Forbidden file type',
      message: 'Định dạng tệp không được phép tải lên vì lý do bảo mật.',
    });
  }

  const rawBase64 = String(data.fileBase64).trim();
  const estimatedBytes = Math.ceil((rawBase64.length * 3) / 4);
  if (estimatedBytes > CONFIG.MAX_UPLOAD_BYTES + 1024) {
    return jsonResponse({
      status: 'error',
      error: 'File too large',
      message: 'Tệp vượt quá giới hạn dung lượng 12 MB.',
    });
  }

  const bytes = Utilities.base64Decode(rawBase64);
  if (bytes.length > CONFIG.MAX_UPLOAD_BYTES) {
    return jsonResponse({
      status: 'error',
      error: 'File too large',
      message: 'Tệp vượt quá giới hạn dung lượng 12 MB.',
    });
  }

  const magicCheck = verifyUploadedMagicBytes(bytes);
  if (!magicCheck.safe) {
    return jsonResponse({
      status: 'error',
      error: 'Forbidden file signature: ' + magicCheck.reason,
      message: 'Tệp bị từ chối do phát hiện chữ ký nhị phân nguy hiểm.',
    });
  }

  const normalizedCategory = verified.verifiedCategory;
  // Strictly use HMAC-verified role signed by Supabase `drive-proxy`
  const normalizedRole = verified.verifiedActorRole;
  const isBackupUpload = normalizedCategory === 'backup';
  const isTimetableUpload =
    !isBackupUpload && (normalizedCategory === 'timetable' || /\[tkb\]/i.test(safeFileName));

  if (isBackupUpload && normalizedRole !== 'teacher') {
    return jsonResponse({
      ok: false,
      status: 'error',
      error: 'Forbidden backup upload',
      message: 'Chỉ Giáo viên chủ nhiệm mới được tải bản sao lưu lên SaoLuu_DuLieu_Lop.',
    });
  }

  if (isTimetableUpload) {
    if (!isAuthorizedTimetableRole(normalizedRole)) {
      return jsonResponse({
        ok: false,
        status: 'error',
        error: 'Forbidden timetable upload',
        message: 'Vai trò xác thực khi đăng ảnh Thời khóa biểu không hợp lệ.',
      });
    }
    if (!isAllowedTimetableImage(safeFileName, mimeType)) {
      return jsonResponse({
        ok: false,
        status: 'error',
        error: 'Invalid timetable file type',
        message: 'Ảnh Thời khóa biểu chỉ chấp nhận định dạng hình ảnh (JPG, PNG, WEBP, HEIC...).',
      });
    }
  }

  const rootFolder = DriveApp.getFolderById(CONFIG.FOLDER_ID);
  const effectiveCategory = isTimetableUpload ? 'timetable' : normalizedCategory;
  const subName = resolveSubfolderName(normalizedRole, effectiveCategory);
  const destFolder = subName ? getOrCreateSubfolder(rootFolder, subName) : rootFolder;

  if (isBackupUpload) {
    lockItemPrivate(destFolder);
  } else if (isTimetableUpload) {
    lockItemViewOnly(destFolder);
  }

  const blob = Utilities.newBlob(bytes, mimeType, safeFileName);
  const file = destFolder.createFile(blob);

  if (isBackupUpload) {
    // Keep class data backups strictly PRIVATE and skip public Sheet index logging.
    lockItemPrivate(file);
  } else {
    lockItemViewOnly(file);
  }

  if (isTimetableUpload) {
    trashOlderTimetableFiles(destFolder, file.getId());
  }

  const fileInfo = {
    id: file.getId(),
    name: file.getName(),
    url: file.getUrl(),
    size: file.getSize(),
    mimeType: file.getMimeType(),
    folderName: CONFIG.FOLDER_NAME,
    createdAt: file.getDateCreated().toISOString(),
  };

  if (!isBackupUpload) {
    appendUploadRowToSheet(fileInfo, data, normalizedRole);
  }

  return jsonResponse({
    status: 'success',
    fileInfo: fileInfo,
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: 'error', message: 'Thiếu dữ liệu gửi lên.' });
    }

    const secrets = getScriptSecrets();
    if (!isSecretUsable(secrets.apiKey) || !isSecretUsable(secrets.hmacSecret)) {
      return jsonResponse({
        status: 'error',
        error: 'key_rotation_required',
        message:
          'Script Properties chưa cấu hình DRIVE_API_KEY / DRIVE_HMAC_SECRET mới (>= 20 ký tự, không dùng khóa cũ đã lộ).',
      });
    }

    const data = JSON.parse(e.postData.contents);

    if (!timingSafeEqualStrings(data.apiKey, secrets.apiKey)) {
      return jsonResponse({ status: 'error', message: 'API Secret Key không hợp lệ.' });
    }

    const action = data.action ? String(data.action).trim().toLowerCase() : 'upload';
    const verified = verifySignedProxyEnvelope(data, action, secrets);
    if (!verified.ok) {
      return jsonResponse({
        ok: false,
        status: 'error',
        error: 'invalid_proxy_signature',
        message: verified.error,
      });
    }

    if (action === 'delete') {
      return handleDelete(data, verified);
    }

    return handleUpload(data, verified);
  } catch (err) {
    return jsonResponse({
      status: 'error',
      message: err && err.message ? err.message : String(err),
    });
  }
}
