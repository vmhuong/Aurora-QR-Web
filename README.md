# Aurora Lounge — Hệ Thống Gọi Món QR & Quản Trị Thu Ngân POS

> **Nền tảng Web Khách hàng & Quầy Thu ngân/Quản trị (POS)** thuộc **Hệ sinh thái Nhà hàng Thông minh Aurora** — đồng bộ dữ liệu thời gian thực qua Firebase Cloud Firestore với ứng dụng Android Bếp KDS ([Aurora-Kds-Android](https://github.com/vmhuong/Aurora-Kds-Android)).

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Firebase%20Hosting-FFCA28?logo=firebase&logoColor=black)](https://qr-ordering-system-1b7d4.web.app)
[![QA Tests](https://img.shields.io/badge/QA%20Tests-76%2F76%20PASS%20(100%25)-22C55E?logo=node.js&logoColor=white)](#bộ-kiểm-thử-tự-động-qa)
[![Firebase](https://img.shields.io/badge/Backend-Firestore%20%26%20Cloud%20Functions%20v2-orange?logo=firebase&logoColor=white)](https://firebase.google.com/)
[![Tailwind CSS](https://img.shields.io/badge/UI-Tailwind%20CSS%20%2B%20HTML5-38B2AC?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Companion App](https://img.shields.io/badge/Android%20KDS-Aurora--Kds--Android-3DDC84?logo=android&logoColor=white)](https://github.com/vmhuong/Aurora-Kds-Android)

---

## Kiến trúc Hệ sinh thái Aurora

Aurora là nền tảng F&B đồng bộ thời gian thực **3-trong-1**, vận hành chung trên hạ tầng Serverless **Cloud Firestore**:

```mermaid
flowchart LR
    QR["Web Khách Gọi Món QR<br/>(index.html)"] <-->|Snapshot Listener| FS[("Cloud Firestore<br/>(Dữ liệu Thời gian thực)")]
    POS["Web Thu Ngân & Quản Trị<br/>(admin.html)"] <-->|Snapshot Listener| FS
    KDS["App Android Bếp KDS & Sơ Đồ Bàn<br/>(Aurora-Kds-Android)"] <-->|Snapshot Listener| FS
    SePay["SePay MB Bank<br/>Webhook"] -->|Cloud Functions v2 / Worker| FS
```

---

## Tính năng & Điểm nhấn Kỹ thuật

### 1. Web Khách hàng Gọi món QR (`index.html`)
- **Bảo mật bàn bằng Token:** Chặn khách tự ý đổi mã bàn trên thanh địa chỉ URL nếu không đi kèm token hợp lệ từ mã QR tại bàn.
- **Động cơ Combo thông minh (`combo-engine.js`):** Hỗ trợ chọn món theo từng nhóm bắt buộc, tự động khóa/ẩn các tùy chọn có phụ thu (`> 0đ`) trong Combo, chuyển mặc định về tùy chọn `0đ` và tự động tách nhỏ các món con gửi sang màn hình Bếp KDS.
- **Chuyển bàn giữ nguyên phiên thời gian thực:** Khi thu ngân chuyển bàn, trình duyệt của khách tại bàn cũ tự động nhận thông báo và chuyển hướng sang bàn mới kèm token hợp lệ mà không làm mất giỏ hàng, voucher hay tài khoản hội viên.
- **Hỗ trợ PWA & Tài nguyên nội bộ:** Tối ưu font/icon cục bộ, tích hợp `manifest.json` và bộ Favicon thương hiệu `AU` (SVG/PNG/ICO).

### 2. Web Thu ngân & Quản trị POS (`admin.html`)
- **Sơ đồ bàn sắp xếp tự nhiên (`A1–C4`):** Hiển thị lưới 12 bàn 3 hàng chuẩn khu vực, bộ lọc tinh gọn 4 trạng thái (`Tất cả`, `Chờ CK`, `Có khách`, `Bàn trống`).
- **Động cơ Voucher & Chống gian lận (`voucher-engine.js`):** Kiểm tra điều kiện hóa đơn tối thiểu (`min_bill`), áp dụng trần giảm tối đa (`max_discount`), hạn sử dụng, voucher tặng món và **khóa độc quyền 1 mã / 1 bàn** (chống dùng 1 mã cho 2 bàn cùng lúc).
- **Hệ thống Hội viên 4 hạng (`loyalty-engine.js`):** Chuẩn hóa số điện thoại Việt Nam (`+84`, `84`, khoảng trắng, ký tự đặc biệt), tự động xếp hạng và tích điểm (`Thành viên 3%`, `Bạc 5%`, `Vàng 7%`, `Kim Cương 10%`), giới hạn trừ điểm không vượt quá 100% hóa đơn.
- **Bảo mật nhân sự & Nhật ký kiểm toán (`admin-auth.js`, `admin-audit.js`):** Phân quyền vai trò, băm mã PIN bằng **SHA-256 kèm Salt** và lưu vết `audit_logs` bất biến (`BILL_SETTLE`, `ORDER_CANCEL`, `ORDER_CANCEL_ITEM`, `TABLE_TRANSFER`).

### 3. Đối soát Thanh toán Ngân hàng Tự động (`functions/index.js` & `sepay-webhook-worker.js`)
- Tự động nhận biến động số dư MB Bank qua **SePay Webhook** (hỗ trợ cả Firebase Cloud Functions v2 và Cloudflare Worker).
- Tự động tách mã bàn từ nội dung chuyển khoản, chống xử lý trùng lặp giao dịch, cảnh báo nếu khách chuyển thiếu tiền và khóa quyền ghi `payment_transactions` trên Firestore Rules chỉ dành cho Bot xác thực.

---

## Bộ Kiểm thử Tự động QA

Hệ thống tích hợp sẵn bộ kiểm thử tự động tại [`test_runner.js`](test_runner.js) với **76 test cases (đạt tỷ lệ 100% PASS)** chia làm 9 nhóm nghiệp vụ:

| Nhóm kiểm thử | Phạm vi kiểm tra | Số lượng |
| :--- | :--- | :---: |
| 1. Voucher & Chống gian lận | Giảm cố định/%, trần `max_discount`, tặng món, hạn dùng, khóa 1 mã/bàn | 12 |
| 2. Khách hàng & Điểm tích lũy | Chuẩn hóa SĐT VN, xếp hạng 4 cấp, tích điểm & giới hạn cấn trừ điểm | 21 |
| 3. Quản lý Combo | Kiểm tra nhóm bắt buộc, tính tổng tiền, tách món KDS, khóa phụ thu `> 0đ` | 9 |
| 4. Nhật ký Audit Log | Ghi nhận kết đơn, hủy món lẻ/cả đơn, chuyển bàn, loại bỏ log thừa | 6 |
| 5. Chuyển bàn & Token URL | Xác thực token QR, chuyển hướng realtime, chặn chuyển hướng sự kiện cũ | 7 |
| 6. Bộ lọc Sơ đồ bàn | Đảm bảo đúng 4 bộ lọc chuẩn và tự reset bộ lọc cũ | 5 |
| 7. Sắp xếp Bàn tự nhiên | Chuẩn hóa tiền tố `Bàn/Table`, xếp đúng 3 hàng `A1–C4`, số 2 chữ số | 5 |
| 8. Kế thừa Voucher khi chuyển bàn | Dọn sạch voucher bàn cũ, đồng bộ bàn mới, chống voucher ma | 6 |
| 9. Kế thừa Hội viên khi chuyển bàn | Chuyển tài khoản khách sang bàn đích, dọn sạch bàn nguồn về trống | 5 |
| **Tổng cộng** | | **76 / 76 PASS** |

---

## Cấu trúc Thư mục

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

## Hướng dẫn Cài đặt & Triển khai

1. **Cấu hình biến môi trường:**
   Sao chép `.env.example` thành `.env` và điền `SEPAY_WEBHOOK_SECRET` (cùng biến môi trường cho Worker nếu sử dụng Cloudflare Worker).
2. **Cấu hình Firebase:**
   Kiểm tra Project ID trong `.firebaserc` và cấu hình Hosting/Functions trong `firebase.json`.
3. **Chạy bộ kiểm thử tự động QA:**
   ```bash
   node test_runner.js
   ```
4. **Triển khai lên Firebase Hosting & Firestore Rules:**
   ```bash
   firebase deploy --only hosting,firestore:rules
   ```

---

## Dự án Liên kết

- **App Android Bếp KDS & Sơ đồ bàn:** [vmhuong/Aurora-Kds-Android](https://github.com/vmhuong/Aurora-Kds-Android)
