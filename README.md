# Duo Sanctuary

Ứng dụng nhắn tin, gọi video HD, ghi âm thoại và gửi file gốc không giới hạn dung lượng **dành riêng cho 2 người** — **cài lên điện thoại, ghép đôi 1 lần duy nhất, từ đó chạm icon App là dùng luôn 24/7** mà không cần bật PC, không thu thập dữ liệu.

## Cài đặt & dùng trên điện thoại

### Android (`DuoSanctuary.apk` có sẵn)
1. Cài file `DuoSanctuary.apk` lên cả 2 máy Android bằng một trong 3 cách:
   - Chép/gửi trực tiếp file `DuoSanctuary.apk` rồi bấm cài đặt.
   - Cắm cáp USB bật USB Debugging và nhấp đúp `install-phone.cmd`.
   - Chạy `start.cmd`, rồi trên điện thoại cùng Wi-Fi mở `http://<IP-LAN-của-PC>:3000/DuoSanctuary.apk` để tải.
2. Mở app **Duo Sanctuary** lần đầu:
   - Chọn **Anh** hoặc **Em**.
   - Bấm **Tạo mã đôi** rồi bấm **Chia sẻ mã ghép đôi cho người yêu** (máy kia chỉ cần dán mã đó 1 lần duy nhất).
   - Giữ mặc định **Dùng ngay 24/7 (Cloud mù E2EE)** và **Ghi nhớ ghép đôi trên máy này** (có thể thêm mã PIN 4 số nếu muốn).
3. Từ lần sau: **chạm icon là vào thẳng phòng ngay**, nhắn tin/gọi video/gửi file gốc mọi lúc mọi nơi qua 4G/5G/Wi-Fi.

### iPhone (iOS)
1. Mở URL web Duo Sanctuary trên **Safari**.
2. Bấm nút **Chia sẻ (Share)** → **Thêm vào MH chính (Add to Home Screen)**.
3. Mở icon **Sanctuary** ngoài màn hình chính → dán cùng **mã đôi** 1 lần → dùng chung phòng 24/7 với máy Android.

## Bảo mật cốt lõi (Zero-Telemetry E2EE)
- **Không cần tin tưởng máy chủ**: Ở chế độ **Dùng ngay 24/7**, app dùng các broker MQTT-over-WSS công cộng làm kênh mù (topic `duo-sanctuary/v2/<roomHash>`). **100% nội dung** (presence, bắt tay ECDH, tin nhắn, cảm xúc, ghi âm, tín hiệu WebRTC SDP/ICE) đều được mã hóa **AES-256-GCM** từ thiết bị trước khi rời máy.
- **Khóa 2/2 người & 6 Emoji Safety Fingerprint**: Chỉ 2 thiết bị giữ cùng mã đôi và khóa phiên `ECDH P-256` mới trao đổi được với nhau; đối chiếu 6 emoji giống nhau trên 2 máy để xác nhận không có MITM.
- **Gọi Video HD & Gửi file gốc không giới hạn**: Truyền thẳng điện thoại ↔ điện thoại (`WebRTC DTLS-SRTP` & `RTCDataChannel` chunk 64 KB mã hóa `AES-256-GCM` + AAD + kiểm tra `SHA-256`). Trên Android, bấm **Tải về** lưu thẳng vào `Downloads/DuoSanctuary/`.
- **Đồng bộ tin nhắn khi máy kia đóng app**: Tin gửi lúc người yêu offline được lưu mã hóa trên máy gửi và tự động đẩy sang ngay khi máy kia mở app lại.
- **Tự chủ hoàn toàn**: Vẫn hỗ trợ chế độ **Máy chủ riêng** (`start.cmd` + [server/index.ts](server/index.ts)) nếu muốn tự host 100% trên LAN/VPS cá nhân hoặc Tailscale.

## Tự động cập nhật qua GitHub (OTA)
- Mọi máy Android cài **Duo Sanctuary** đều tự kiểm tra bản mới từ **`ledinhphanhieu-source/DuoSanctuary`** (`version.json` + fallback GitHub Releases API).
- Khi có bản mới, thanh **`Đã có bản mới v...`** hiện ra — bấm **`Cập nhật ngay`** để app tự tải APK, kiểm tra toàn vẹn **SHA-256**, rồi mở trình cài đặt ngay trong máy.
- Khi có code mới cần phát hành cho mọi máy:
```bash
cmd /c publish-update.cmd "Nội dung cập nhật mới"
```
Script sẽ tự kiểm tra `typecheck`, `test`, build APK ký số, cập nhật `version.json`, đẩy lên GitHub dưới tài khoản chính `ledinhphanhieu-source` và tạo GitHub Release đính kèm `DuoSanctuary.apk`.

## Lệnh dành cho lập trình viên
```bash
npm run typecheck          # Kiểm tra TypeScript strict
npm test                   # Chạy toàn bộ test (E2EE, Signaling, MQTT, Updater)
npm run build              # Build web app (dist/)
cmd /c build-apk.cmd       # Build lại DuoSanctuary.apk có ký số release
cmd /c install-phone.cmd   # Cài DuoSanctuary.apk qua USB (adb)
cmd /c connect-wifi-adb.cmd # Ghép nối Gỡ lỗi không dây (Wireless ADB)
cmd /c publish-update.cmd  # Đẩy bản cập nhật mới lên GitHub OTA
```
