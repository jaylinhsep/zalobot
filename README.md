# VSV-Bridge (`zalo-tg` + `vsv-bot`)

Hệ thống tự động đẩy kế hoạch trucking VSV sang các nhóm Zalo, đã tích hợp sẵn toàn bộ các tính năng & bản vá:

- **`zalo-tg`**:
  - Khóa cứng **1 chiều** (chỉ đẩy từ hệ thống sang Zalo, không dội tin Zalo về Telegram).
  - Mở API nội bộ `127.0.0.1:3005` (`/groups`, `/send`, `/recall`), không gửi bản sao vào Topic Telegram.
  - Tách kết nối Zalo độc lập với Telegram polling (tránh sập khi gặp lỗi `409 Conflict`).
- **`vsv-bot`**:
  - Chỉ lấy **Hàng Nhập (`N`)**, bỏ qua Hàng Xuất (`X`).
  - Lịch tự động **18:00 (giờ VN)** lấy kế hoạch **ngày mai (D+1)**, lặp lại mỗi **15 phút** cho đến khi đủ thông tin.
  - Chỉ gửi chuyến đủ cả **Biển số xe + Tên tài xế + Số điện thoại**.
  - Tự phát hiện thay đổi tài xế/biển số → **thu hồi tin nhắn cũ trên Zalo** và **gửi lại tin mới**.
  - Ưu tiên quy tắc **`Kho trả` (`/addkho`)** trước **`Khách hàng` (`/add`)**.
  - Đầy đủ bảng điều khiển `/menu` với nút bấm trực tiếp trên Telegram + hỗ trợ `/run homnay`, `/run ngaymai`, `/run ngaymot`, `/run YYYY-MM-DD`.

## Cài đặt trên VPS mới (Ubuntu 22.04 / 24.04)

### Bước 1: Clone & chạy script cài đặt tự động
```bash
git clone https://github.com/jaylinhsep/zalobot.git /root/zalobot
cd /root/zalobot
bash setup-vps.sh
```

### Bước 2: Điền `.env`
1. `nano /root/zalo-tg/.env` → điền `TG_TOKEN` (Bot #1) và `TG_GROUP_ID` (`-100...`).
   *(Khuyên dùng: vào `@BotFather` tạo hẳn 1 token mới cho Bot #1 để không bao giờ bị trùng token cũ).*
2. `nano /root/vsv-bot/.env` → điền `BOT_TOKEN` (Bot #2) và `ADMIN_IDS` (ID Telegram của bạn).

### Bước 3: Khởi chạy bằng PM2 (tự sống lại khi crash hoặc VPS reboot)
```bash
pm2 start /root/zalo-tg/dist/index.js --name zalo-tg --cwd /root/zalo-tg --node-args='--disable-warning=DEP0205'
pm2 start /root/vsv-bot/index.js --name vsv-bot --cwd /root/vsv-bot --node-args='--dns-result-order=ipv4first'
pm2 save
pm2 startup
```

### Bước 4: Đăng nhập Zalo & Thêm lại các nhóm khách hàng
1. Nhắn `/login` cho Bot #1 (hoặc trong Group Telegram) và quét QR Zalo.
2. Nhắn `/groups` cho Bot #2 để xem toàn bộ ID nhóm Zalo.
3. Gán lại khách hàng bằng:
   - `/addkho VSV <ZALO_ID> <TÊN_KHO>` (ưu tiên theo kho trả)
   - `/add VSV <ZALO_ID> <TÊN_KHÁCH>` (theo tên khách hàng)

### Cập nhật sau này khi có code mới trên GitHub
```bash
cd /root/zalobot
git pull origin main
cp -f vsv-bot/index.js vsv-bot/dashboard.js /root/vsv-bot/
pm2 restart vsv-bot
```

### Lệnh quản lý PM2 hay dùng
- `pm2 status`: Xem trạng thái 2 bot.
- `pm2 logs zalo-tg` / `pm2 logs vsv-bot`: Xem log trực tiếp.
- `pm2 restart all`: Khởi động lại cả 2 bot.
