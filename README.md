# Aurora Lounge — Hệ Thống Gọi Món QR & Quản Trị Thu Ngân POS (Web)

> **Nền tảng Web Khách hàng & Quầy Thu ngân/Admin (POS)** thuộc **Hệ sinh thái Nhà hàng Thông minh Aurora** — đồng bộ thời gian thực qua Firebase Cloud Firestore với ứng dụng Android Bếp KDS ([Aurora-Kds-Android](https://github.com/vmhuong/Aurora-Kds-Android)).

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Firebase%20Hosting-FFCA28?logo=firebase&logoColor=black)](https://qr-ordering-system-1b7d4.web.app)
[![QA Tests](https://img.shields.io/badge/QA%20Tests-76%2F76%20PASS%20(100%25)-22C55E?logo=node.js&logoColor=white)](#bộ-kiểm-thử-tự-động-qa-7676-pass)
[![Firebase](https://img.shields.io/badge/Backend-Firestore%20%26%20Cloud%20Functions%20v2-orange?logo=firebase&logoColor=white)](https://firebase.google.com/)
[![Tailwind CSS](https://img.shields.io/badge/UI-Tailwind%20CSS%20%2B%20HTML5-38B2AC?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Companion App](https://img.shields.io/badge/Android%20KDS-Aurora--Kds--Android-3DDC84?logo=android&logoColor=white)](https://github.com/vmhuong/Aurora-Kds-Android)

---

## 1. Tổng quan & Giá trị Kỹ thuật

Dự án giải quyết bài toán vận hành nhà hàng theo thời gian thực không cần máy chủ vật lý tại quán (**Serverless Real-time Architecture**), kết nối liền mạch 3 điểm chạm:
1. **Khách hàng (`index.html`):** Quét QR tại bàn để gọi món, chọn Combo, áp dụng Voucher, theo dõi trạng thái chế biến và thanh toán VietQR.
2. **Thu ngân / Quản trị (`admin.html`):** Điều phối sơ đồ bàn 3 khu vực (`A1–C4`), chuyển/tách bàn, kết sổ hóa đơn, quản lý thực đơn, nhân sự và kiểm toán hoạt động.
3. **Bếp / Phục vụ (`Aurora-Kds-Android`):** Nhận đơn tức thì trên máy tính bảng Android qua Firestore Snapshot Listeners.

### Chỉ số & Điểm nhấn cho Nhà tuyển dụng
* **Kiểm thử tự động (QA):** **76/76 test cases PASS (100%)** chia thành 9 bộ kiểm thử nghiệp vụ tại [`test_runner.js`](test_runner.js).
* **Chống gian lận & Toàn vẹn dữ liệu:** Khóa độc quyền **1 mã Voucher / 1 bàn** tại cùng thời điểm; nhật ký `audit_logs` và `loyalty_transactions` được khóa **Append-Only (Bất biến)** trên [`firestore.rules`](firestore.rules).
* **Đối soát ngân hàng tự động:** Tích hợp **SePay MB Bank Webhook** qua **Cloud Functions v2** và **Cloudflare Worker**, tự động trích xuất mã bàn từ nội dung chuyển khoản và chặn trùng lặp giao dịch.
* **Chuyển bàn giữ nguyên phiên (Live Session Migration):** Khi thu ngân chuyển bàn, phiên web của khách tại bàn cũ nhận tín hiệu realtime để chuyển hướng sang bàn mới kèm Token hợp lệ, bảo toàn giỏ hàng, voucher và tài khoản hội viên.

---

## 2. Kiến trúc Hệ sinh thái Aurora

```mermaid
flowchart LR
    QR["Web Khách Gọi Món QR<br/>(index.html)"] <-->|Snapshot Listener| FS[("Cloud Firestore<br/>(Real-time Database)")]
    POS["Web Thu Ngân & Admin POS<br/>(admin.html)"] <-->|Snapshot Listener| FS
    KDS["App Android Bếp KDS<br/>(Aurora-Kds-Android)"] <-->|Snapshot Listener| FS
    SePay["SePay MB Bank<br/>Webhook"] -->|Cloud Functions v2 / Worker| FS
```

---

## 3. Các Module Nghiệp vụ Lõi

### 3.1. Web Khách hàng Gọi món QR (`index.html`)
* **Xác thực Token theo bàn:** Chặn khách tự ý đổi mã bàn trên URL nếu không có Token hợp lệ từ mã QR.
* **Smart Combo Engine (`assets/js/services/combo-engine.js`):**
  * Kiểm tra đủ nhóm món bắt buộc trước khi thêm giỏ.
  * Tự động **khóa/ẩn tùy chọn có phụ thu (`> 0đ`)** đối với món con trong Combo và chuyển mặc định về tùy chọn miễn phí `0đ`.
  * Tự động tách Combo thành các món con độc lập gửi xuống KDS bếp để chế biến song song.

### 3.2. Quầy Thu ngân & Quản trị POS (`admin.html`)
* **Sơ đồ bàn sắp xếp tự nhiên (`A1–C4`):** Chuẩn hóa tiền tố `Bàn/Table`, sắp xếp theo khu vực và số tự nhiên (hỗ trợ cả số 2 chữ số), lọc nhanh theo 4 trạng thái (`Tất cả`, `Chờ CK`, `Có khách`, `Bàn trống`).
* **Anti-Fraud Voucher Engine (`assets/js/services/voucher-engine.js`):** Kiểm tra `min_bill`, trần giảm `%` (`max_discount`), khung giờ hiệu lực (`valid_from` / `valid_to`), voucher tặng món và khóa độc quyền 1 mã/bàn.
* **Customer Loyalty 4 hạng (`assets/js/services/loyalty-engine.js`):** Chuẩn hóa SĐT Việt Nam (`+84`, `84`, khoảng trắng, ký tự đặc biệt), tự động nâng hạng (`Thành viên 3%`, `Bạc 5%`, `Vàng 7%`, `Kim Cương 10%`) và chặn trừ điểm vượt quá 100% hóa đơn.
* **Bảo mật & Kiểm toán (`admin-auth.js`, `admin-audit.js`):** Mã PIN nhân viên băm một chiều **SHA-256 kèm Salt**; ghi nhận đầy đủ sự kiện `BILL_SETTLE`, `ORDER_CANCEL`, `ORDER_CANCEL_ITEM`, `TABLE_TRANSFER`.

### 3.3. Tự động hóa Thanh toán (`functions/index.js` & `sepay-webhook-worker.js`)
* Xác thực chữ ký/Secret Token từ biến môi trường (`SEPAY_WEBHOOK_SECRET`).
* Chống xử lý trùng mã giao dịch (`txId`), cảnh báo thu ngân nếu khách chuyển thiếu tiền hoặc chuyển vào bàn đã kết sổ tiền mặt trước đó.

---

## 4. Bộ Kiểm thử Tự động QA (`76/76 PASS`)

Chạy trực tiếp qua Node.js (`node test_runner.js`) với 9 bộ kiểm thử chuyên sâu:

| Nhóm kiểm thử | Phạm vi kiểm tra | Số lượng |
| :--- | :--- | :---: |
| 1. Voucher & Chống gian lận | Giảm cố định/%, trần `max_discount`, tặng món, hạn dùng, khóa 1 mã/bàn | 12 |
| 2. Khách hàng & Điểm tích lũy | Chuẩn hóa SĐT VN, xếp hạng 4 cấp, tích điểm & giới hạn cấn trừ điểm | 21 |
| 3. Quản lý Combo | Kiểm tra nhóm bắt buộc, tính tổng tiền, tách món KDS, khóa phụ thu `> 0đ` | 9 |
| 4. Nhật ký Audit Log | Ghi nhận kết đơn, hủy món lẻ/cả đơn, chuyển bàn | 6 |
| 5. Chuyển bàn & Token URL | Xác thực token QR, chuyển hướng realtime, chặn chuyển hướng sự kiện cũ | 7 |
| 6. Bộ lọc Sơ đồ bàn | Đảm bảo đúng 4 bộ lọc chuẩn và tự reset bộ lọc cũ | 5 |
| 7. Sắp xếp Bàn tự nhiên | Chuẩn hóa tiền tố, xếp đúng 3 hàng `A1–C4`, số 2 chữ số | 5 |
| 8. Kế thừa Voucher khi chuyển bàn | Dọn sạch voucher bàn cũ, đồng bộ bàn mới, chống voucher ma | 6 |
| 9. Kế thừa Hội viên khi chuyển bàn | Chuyển tài khoản khách sang bàn đích, dọn sạch bàn nguồn về trống | 5 |
| **Tổng cộng** | | **76 / 76 PASS** |

---

## 5. Cấu trúc Thư mục

```text
QR System/
├── index.html                      # Giao diện Khách hàng quét QR gọi món
├── admin.html                      # Giao diện Quản trị & Thu ngân POS
├── firestore.rules                 # Luật bảo mật Firestore (log bất biến & xác thực Bot)
├── firebase.json                   # Cấu hình Firebase Hosting, Rewrites & Functions
├── functions/
│   └── index.js                    # Cloud Functions v2 (SePay webhook, API đơn hàng & đăng nhập)
├── sepay-webhook-worker.js         # Cloudflare Worker xử lý SePay Webhook
├── test_runner.js                  # Bộ 76 bài kiểm thử tự động QA
├── .env.example                    # Mẫu biến môi trường (không chứa khóa bí mật)
└── assets/
    ├── img/                        # Bộ Favicon thương hiệu AU (SVG/PNG/ICO)
    └── js/
        ├── services/               # Nghiệp vụ lõi (Combo, Loyalty, Voucher Engine)
        ├── admin/                  # Các module quản trị POS, KDS, Audit, Staff
        ├── sepay-service.js        # Dịch vụ đồng bộ thanh toán SePay
        └── vietqr-service.js       # Tạo mã QR thanh toán VietQR động
```

---

## 6. Cài đặt & Triển khai

```bash
# 1. Tạo file môi trường từ mẫu
cp .env.example .env

# 2. Chạy toàn bộ 76 bài kiểm thử tự động
node test_runner.js

# 3. Triển khai lên Firebase Hosting & Firestore Rules
firebase deploy --only hosting,firestore:rules
```

---

## 7. Dự án Liên kết trong Hệ sinh thái

* **App Android Bếp KDS & Sơ đồ bàn:** [vmhuong/Aurora-Kds-Android](https://github.com/vmhuong/Aurora-Kds-Android)
* **Web Demo Live:** [https://qr-ordering-system-1b7d4.web.app](https://qr-ordering-system-1b7d4.web.app)
