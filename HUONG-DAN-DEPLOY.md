# Hướng dẫn Deploy `app-10t4` lên Cloudflare Workers & Tự động cập nhật từ GitHub

> **Link Production chính thức (Cloudflare Workers):**
> **`https://app-10t4.vuminhquan2011ct.workers.dev`**
>
> Hệ thống hiện chạy trên **Cloudflare Workers Static Assets** (`wrangler.json` + `public/_headers`) kết hợp **Supabase Backend** và **Shield v3 FORTRESS** (`EXPO_PUBLIC_SERVER_SECURITY_MODE=1`). Không còn sử dụng Vercel hay Netlify cho bản chính thức.

---

## 1. Tự động Deploy GitHub → Cloudflare Workers (Khuyến nghị)

Dự án đã có sẵn GitHub Actions workflow tại [`.github/workflows/deploy-cloudflare.yml`](.github/workflows/deploy-cloudflare.yml). Mỗi khi bạn push code lên nhánh `main` (hoặc bấm **Run workflow** thủ công trong tab **Actions**), GitHub sẽ tự động:
1. Cài dependencies (`npm ci`) và chạy toàn bộ TypeScript + unit tests (`tsc`, `core`, `saved-search`, `ship`).
2. Build bản web sạch (`npx expo export --platform web`) với `EXPO_PUBLIC_SERVER_SECURITY_MODE=1` (tuyệt đối không đưa khóa Drive vào client bundle).
3. Quét kiểm tra chống rò rỉ bí mật trong `dist/` và xác nhận `dist/_headers` có đầy đủ `Content-Security-Policy` & `max-age=0, must-revalidate`.
4. Deploy lên **`https://app-10t4.vuminhquan2011ct.workers.dev`** qua `cloudflare/wrangler-action@v3`.
5. Chạy Live Smoke Check xác nhận `HTTP 200` + header `Content-Security-Policy`.

### Cài đặt 2 GitHub Secrets (làm duy nhất 1 lần)

Vào kho GitHub của dự án → **Settings → Secrets and variables → Actions → New repository secret** và thêm đủ **2 secrets**:

| Tên Secret | Cách lấy |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Mở [Cloudflare Dashboard](https://dash.cloudflare.com) (đúng tài khoản `vuminhquan2011ct`) → **My Profile → API Tokens → Create Token** → chọn template **Edit Cloudflare Workers** → tạo và dán token vào đây. |
| `CLOUDFLARE_ACCOUNT_ID` | Ở [Cloudflare Dashboard](https://dash.cloudflare.com) (tài khoản `vuminhquan2011ct`) → **Workers & Pages** → nhìn cột bên phải mục **Account ID** (chuỗi 32 ký tự hex). |

*(Tùy chọn)* Trong tab **Variables** (Repository variables), có thể đặt `EXPO_PUBLIC_SUPABASE_URL` và `EXPO_PUBLIC_SUPABASE_ANON_KEY` nếu muốn ghi đè cấu hình mặc định. **Tuyệt đối không** tạo biến public chứa khóa bí mật Google Apps Script / Drive trên GitHub hay `.env.local`.

### Cách đẩy cập nhật hằng ngày (qua GitHub Actions)

```bash
# Đẩy GitHub (main) + Supabase Backend, để GitHub Actions tự build & deploy Cloudflare:
npm run up -- --via-github

# Hoặc chỉ đẩy code lên GitHub:
git add -A
git commit -m "cap nhat giao dien"
git push origin main
```

---

## 2. Deploy trực tiếp 1 lệnh từ máy tính (`npm run up`)

Nếu muốn build và deploy Cloudflare ngay từ máy tính cùng lúc với GitHub & Supabase:

```bash
# Full auto (Shield v3 Guard -> Tests -> GitHub -> Supabase -> Build dist/ -> Cloudflare -> Live Smoke)
npm run up

# Chế độ nhanh (bỏ qua 4 Edge Functions nếu supabase/functions/ không đổi)
npm run up:fast

# Chạy kiểm tra trước khi đẩy thật (không push/deploy)
npm run up -- --dry-run
```

### Lưu ý khi Wrangler cục bộ đăng nhập nhầm tài khoản Cloudflare

Nếu chạy `npm run up` cục bộ mà thấy URL không phải `https://app-10t4.vuminhquan2011ct.workers.dev` (ví dụ bị đẩy sang `lop10t4-fpt.workers.dev`), `scripts/ship.mjs` sẽ cảnh báo ngay. Hãy đổi tài khoản Wrangler cục bộ:

```bash
npx wrangler logout
npx wrangler login
```

Đăng nhập lại bằng đúng tài khoản Cloudflare sở hữu subdomain `vuminhquan2011ct.workers.dev`, hoặc dùng `npm run up -- --via-github` để giao việc deploy Cloudflare cho GitHub Actions.

---

## 3. Cấu hình môi trường cục bộ (`.env.local`) & Khi đang code

1. Sao chép `.env.example` thành `.env.local` và điền:
   ```env
   EXPO_PUBLIC_SUPABASE_URL=https://srvpvlpvwgfiaogsaiiq.supabase.co
   EXPO_PUBLIC_SUPABASE_ANON_KEY=<SUPABASE_PUBLISHABLE_KEY>
   EXPO_PUBLIC_SERVER_SECURITY_MODE=1
   EXPO_PUBLIC_DRIVE_FOLDER_ID=1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D
   EXPO_PUBLIC_DRIVE_FOLDER_NAME=K8T4_app
   ```
2. Chạy dev web cục bộ:
   ```bash
   npx expo start --web
   ```
3. Chi tiết cấu hình Supabase Edge Functions, Secrets, CORS (`https://app-10t4.vuminhquan2011ct.workers.dev`) và Google Apps Script xem thêm tại [`supabase/DEPLOY_P0B_AND_APPS_SCRIPT.md`](supabase/DEPLOY_P0B_AND_APPS_SCRIPT.md).
