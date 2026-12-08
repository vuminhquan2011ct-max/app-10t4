# Hướng dẫn triển khai bảo mật `P0-B` (Supabase Edge Functions) & Cập nhật Google Apps Script

> **Production Shield v3 FORTRESS**: Ứng dụng Production chạy tại **`https://app-10t4.vuminhquan2011ct.workers.dev`** (Cloudflare Workers, tự động deploy từ GitHub Actions qua `.github/workflows/deploy-cloudflare.yml`) với `EXPO_PUBLIC_SERVER_SECURITY_MODE=1` bắt buộc (fail-closed). Hãy thực hiện lần lượt **Phần A** (1 phút) rồi **Phần B** (5 phút) để khóa kín toàn bộ Google Apps Script & Supabase Edge Functions.

---

## Phần A — Xoay khóa mới & Cập nhật Google Apps Script Drive `K8T4_app` (Bắt buộc — 1 phút)

Phiên bản Shield v3 FORTRESS của [`scripts/google-apps-script-k8t4-drive.gs`](../scripts/google-apps-script-k8t4-drive.gs) **đã khóa tuyệt đối mọi truy cập trực tiếp từ trình duyệt**:
- Đọc khóa từ **Script Properties** (`DRIVE_API_KEY`, `DRIVE_HMAC_SECRET`), từ chối ngay khóa cũ đã lộ (`K8T4_SUPER_SECRET_KEY_2026`).
- Bắt buộc chữ ký **HMAC-SHA256** (`proxySignature`) + `proxyTimestampMs` (±90s) + `proxyNonce` chống phát lại (`CacheService`) do Supabase Edge Function `drive-proxy` ký; **không bao giờ tin `actorRole` từ người gọi trực tiếp**.
- Kiểm tra Magic-Byte nhị phân (chặn EXE/ELF/HTML/SVG/PHP giả dạng ảnh), khoá cứng `CONFIG.FOLDER_ID`, kiểm tra thư mục cha đệ quy khi xoá và chống Formula Injection (`=`, `+`, `-`, `@`).

1. Sinh 2 khóa ngẫu nhiên mới (32 bytes = 64 ký tự hex):
   ```bash
   node -e "const c=require('crypto'); console.log('DRIVE_API_KEY=' + c.randomBytes(32).toString('hex')); console.log('DRIVE_HMAC_SECRET=' + c.randomBytes(32).toString('hex'));"
   ```
2. Mở [https://script.google.com](https://script.google.com) → chọn dự án Apps Script đang gắn với thư mục `K8T4_app`.
3. Vào **Project Settings → Script Properties → Add script property**, nạp 2 khóa mới vừa sinh: `DRIVE_API_KEY` và `DRIVE_HMAC_SECRET`.
4. Dán toàn bộ nội dung file `scripts/google-apps-script-k8t4-drive.gs` (KHÔNG dán khóa vào code).
5. Bấm **Deploy** → **New deployment** *(khuyến nghị tạo deployment mới và Archive bản cũ để vô hiệu hóa hoàn toàn URL cũ đã lộ!)* — *(Execute as: Me | Who has access: Anyone)* — sao chép URL mới vào Supabase Secret `DRIVE_SCRIPT_URL`.

---

## Phần B — Triển khai `P0-B` Supabase Edge Functions & Migration (5 phút)

### Bước 1: Đăng nhập & liên kết dự án Supabase CLI
```bash
npx supabase login
npx supabase link --project-ref <MA_PROJECT_REF_CUA_BAN>
```

### Bước 2: Chạy Migration bảo mật `20261127_p0b_security_hardening.sql`
Mở **Supabase Dashboard → SQL Editor** (hoặc chạy `npx supabase db push`) và thực thi file:
- `supabase/migrations/20261127_p0b_security_hardening.sql`

*(Tùy chọn tạo bảng lưu khóa chống brute-force bền vững cho `pro-vault-verify`)*:
```sql
create table if not exists private.security_lockouts (
  lock_key text primary key,
  failed_attempts int not null default 0,
  lockout_count int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
revoke all on table private.security_lockouts from public, anon, authenticated;
```

**Quan trọng — Cho phép `service_role` truy vấn schema `private` từ Edge Functions**:
- Vào **Supabase Dashboard → Project Settings → API → Exposed schemas**, thêm `private` vào danh sách *(yên tâm: Migration đã chạy `REVOKE ALL ON SCHEMA private FROM public, anon, authenticated;` nên chỉ `service_role` bên trong Edge Functions mới đọc/ghi được!)*.

**Tạo mã mời Giáo viên (`private.teacher_invite_codes`)** *(thay `MA_MOI_BI_MAT_CUA_BAN` bằng mã mạnh >= 8 ký tự)*:
```sql
insert into private.teacher_invite_codes (code_hash, role, label, max_uses, expires_at)
values (
  encode(extensions.digest('MA_MOI_BI_MAT_CUA_BAN', 'sha256'), 'hex'),
  'teacher',
  'Mã mời GVCN 10T4',
  5,
  now() + interval '90 days'
);
```

### Bước 3: Tạo hash PBKDF2-SHA256 cho Pro Vault (KHÔNG lưu mật khẩu thô)
Chạy lệnh Node 1 dòng cục bộ để tạo chuỗi `pbkdf2_sha256$...` cho mật khẩu & mã PIN 7 số của bạn:
```bash
node -e "const c=require('crypto'),h=(s)=>{const salt=c.randomBytes(16).toString('hex');const dk=c.pbkdf2Sync(s,salt,100000,32,'sha256').toString('hex');return 'pbkdf2_sha256$100000$'+salt+'$'+dk;}; console.log('PWD:', h(process.argv[1])); console.log('PIN:', h(process.argv[2]));" "MAT_KHAU_PRO_CUA_BAN" "1234567"
```

### Bước 4: Nạp Secrets lên Supabase Edge Functions
```bash
npx supabase secrets set \
  PRO_VAULT_PASSWORD_HASH="pbkdf2_sha256$100000$..." \
  PRO_VAULT_PIN_HASH="pbkdf2_sha256$100000$..." \
  DRIVE_SCRIPT_URL="https://script.google.com/macros/s/<URL_DEPLOYMENT_MOI>/exec" \
  DRIVE_API_KEY="<KHOA_64_HEX_MOI_KHOP_SCRIPT_PROPERTIES>" \
  DRIVE_HMAC_SECRET="<KHOA_HMAC_64_HEX_MOI_KHOP_SCRIPT_PROPERTIES>" \
  DRIVE_FOLDER_ID="1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D" \
  DRIVE_FOLDER_NAME="K8T4_app" \
  SECURITY_HASH_PEPPER="<CHUOI_64_HEX_NGAU_NHIEN>" \
  PRO_VAULT_SIGNING_SECRET="<CHUOI_64_HEX_NGAU_NHIEN>" \
  AUTH_WORK_SIGNING_SECRET="<CHUOI_64_HEX_NGAU_NHIEN_KHAC>" \
  ALLOWED_ORIGINS="https://app-10t4.vuminhquan2011ct.workers.dev"
```
*(Ghi chú: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, và `SUPABASE_SERVICE_ROLE_KEY` được Supabase tự động cấp sẵn cho Edge Functions.)*

#### Flood Shield v4 — chống "triệu tài khoản giả đăng nhập"
- `AUTH_WORK_SIGNING_SECRET` (**bắt buộc** để bật thử thách Proof-of-Work). Tạo bằng:
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
  Nếu thiếu, app **vẫn đăng nhập bình thường** (fail-open), chỉ mất lớp thử thách — giới hạn đồng thời & cắt tải vẫn hoạt động.
- `AUTH_ADMISSION_BUDGET_PER_MINUTE` (tùy chọn, mặc định `600`): số lượt gọi `auth-gateway`/phút/isolate trước khi bắt đầu thử thách.
  Thang leo: `< 1x` bình thường → `≥ 1x` thử thách nhẹ → `≥ 2x` thử thách vừa → `≥ 4x` thử thách nặng + cắt tải.
- Học sinh thật **không phải làm gì**: app tự giải thử thách (thường < 1 giây) rồi tự gửi lại.

### Bước 5: Deploy cả 4 Edge Functions
```bash
# pro-vault-verify, auth-gateway & security-trap cần gọi trước/ngoài phiên JWT nên dùng --no-verify-jwt
npx supabase functions deploy pro-vault-verify --no-verify-jwt --use-api --yes
npx supabase functions deploy auth-gateway --no-verify-jwt --use-api --yes
npx supabase functions deploy security-trap --no-verify-jwt --use-api --yes

# drive-proxy bắt buộc JWT hợp lệ (Authorization: Bearer <token>)
npx supabase functions deploy drive-proxy --use-api --yes
```

### Bước 6: Kiểm tra nhanh (Smoke Test)
```bash
# 1. Kiểm tra Pro Vault từ chối sai PIN (mong đợi HTTP 401)
curl -i -X POST "https://<PROJECT_REF>.supabase.co/functions/v1/pro-vault-verify" \
  -H "Content-Type: application/json" \
  -H "apikey: <SUPABASE_ANON_KEY>" \
  -d '{"mode":"pin","secret":"0000000","deviceId":"smoke-test"}'

# 2. Kiểm tra Drive Proxy từ chối request không có JWT (mong đợi HTTP 401)
curl -i -X POST "https://<PROJECT_REF>.supabase.co/functions/v1/drive-proxy" \
  -H "Content-Type: application/json" \
  -d '{"action":"delete","payload":{"fileId":"invalid"}}'
```

### Bước 7: Kích hoạt Tự động Deploy GitHub → Cloudflare Workers (`https://app-10t4.vuminhquan2011ct.workers.dev`)
1. Vào **GitHub Repo → Settings → Secrets and variables → Actions → New repository secret** và thêm đủ **2 GitHub Secrets**:
   - `CLOUDFLARE_API_TOKEN`: Token quyền **Edit Cloudflare Workers** tạo trong Cloudflare Dashboard của tài khoản `vuminhquan2011ct`.
   - `CLOUDFLARE_ACCOUNT_ID`: Account ID của tài khoản Cloudflare `vuminhquan2011ct` (xem tại **Cloudflare Dashboard → Workers & Pages → Account ID**).
2. Workflow [`.github/workflows/deploy-cloudflare.yml`](../.github/workflows/deploy-cloudflare.yml) luôn ép `EXPO_PUBLIC_SERVER_SECURITY_MODE: '1'`, tự kiểm tra chống rò rỉ bí mật trong `dist/` + CSP trong `dist/_headers`, deploy lên **`https://app-10t4.vuminhquan2011ct.workers.dev`**, và chạy Live Smoke Check (`HTTP 200` + `Content-Security-Policy`).
3. Push lên nhánh `main` (hoặc chạy `npm run up -- --via-github`) và kiểm tra đăng nhập, Gói Pro, và tải/xoá ảnh Drive hoạt động trơn tru trên `https://app-10t4.vuminhquan2011ct.workers.dev`.
4. *(Dọn dẹp sau khi đã xác nhận 100% ổn định)*:
   - Đảm bảo `.env.local` và GitHub Variables/Secrets **không** chứa biến public khóa Drive (`EXPO_PUBLIC_DRIVE_API_KEY` / `EXPO_PUBLIC_DRIVE_API_URL`) để trình duyệt không bao giờ chứa khóa Apps Script.
   - Chạy `DELETE FROM public.class_state WHERE id = 'class10t4_accounts_v1';` trong Supabase SQL Editor để xoá sạch bản sao bảng tài khoản cũ.
