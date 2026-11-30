# Aurora Lounge — QR Table Ordering & Restaurant POS Web App

> **Web Client & Cashier/Admin POS** of the **Aurora Restaurant Ecosystem** — real-time synchronized via Firebase Cloud Firestore with the native Android Kitchen Display System ([Aurora-Kds-Android](https://github.com/vmhuong/Aurora-Kds-Android)).

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Firebase%20Hosting-FFCA28?logo=firebase&logoColor=black)](https://qr-ordering-system-1b7d4.web.app)
[![QA Tests](https://img.shields.io/badge/QA%20Tests-76%2F76%20Passing%20(100%25)-22C55E?logo=node.js&logoColor=white)](#automated-qa-test-suite)
[![Firebase](https://img.shields.io/badge/Backend-Firestore%20%26%20Cloud%20Functions%20v2-orange?logo=firebase&logoColor=white)](https://firebase.google.com/)
[![Tailwind CSS](https://img.shields.io/badge/UI-Tailwind%20CSS%20%2B%20HTML5-38B2AC?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Companion App](https://img.shields.io/badge/Android%20KDS-Aurora--Kds--Android-3DDC84?logo=android&logoColor=white)](https://github.com/vmhuong/Aurora-Kds-Android)

---

## Ecosystem Architecture

Aurora is a **3-in-1 real-time F&B platform** sharing a single serverless **Cloud Firestore** backend:

```mermaid
flowchart LR
    QR["Customer QR Web<br/>(index.html)"] <-->|Snapshot Listener| FS[("Cloud Firestore<br/>(Real-time DB)")]
    POS["Admin & Cashier POS<br/>(admin.html)"] <-->|Snapshot Listener| FS
    KDS["Android KDS & Floor Plan<br/>(Aurora-Kds-Android)"] <-->|Snapshot Listener| FS
    SePay["SePay MB Bank<br/>Webhook"] -->|Cloud Functions v2 / Worker| FS
```

---

## Key Features & Engineering Highlights

### 1. Customer QR Ordering (`index.html`)
- **Table-Scoped Token Security:** Prevents unauthorized URL tampering by validating table QR tokens on entry.
- **Smart Combo Engine (`combo-engine.js`):** Supports multi-group combo selections, automatically locks/hides paid add-on options (`> 0 VND`) inside combos, falls back to free `0 VND` defaults, and splits combos into individual items for the kitchen KDS.
- **Real-time Table Transfer Continuity:** When staff transfer a table, active customer sessions receive a live redirect with the new table token while preserving cart, applied vouchers, and loyalty account.
- **PWA & Offline-Ready Assets:** Local vendor fonts/icons with manifest support and custom brand SVG/ICO favicons.

### 2. Cashier & Admin POS (`admin.html`)
- **Natural-Sorted Floor Plan (`A1–C4`):** 12-table 3-row layout with simplified 4-state filtering (`All`, `Pending Transfer`, `Occupied`, `Available`).
- **Anti-Fraud Voucher Engine (`voucher-engine.js`):** Enforces `min_bill`, percentage `max_discount` caps, validity windows (`valid_from` / `valid_to`), free-item vouchers, and **single-table exclusivity locking** (prevents using one code on two tables simultaneously).
- **4-Tier Customer Loyalty (`loyalty-engine.js`):** Normalizes Vietnamese phone numbers (`+84` / `84` / spaces/symbols), calculates tier cashback (`3%` Member, `5%` Silver, `7%` Gold, `10%` Diamond), and caps point redemption at 100% of the bill.
- **Staff Security & Immutable Audit Logs (`admin-auth.js`, `admin-audit.js`):** Role-based access with **SHA-256 salted PIN** hashing and append-only `audit_logs` (`BILL_SETTLE`, `ORDER_CANCEL`, `ORDER_CANCEL_ITEM`, `TABLE_TRANSFER`).

### 3. Serverless Bank Settlement (`functions/index.js` & `sepay-webhook-worker.js`)
- Automated MB Bank transfer verification via **SePay Webhook** (Cloud Functions v2 + Cloudflare Worker).
- Automatic table-code extraction from transfer memos, duplicate transaction protection, underpayment alerts, and Firestore Security Rules restricting `payment_transactions` creation to authenticated bot credentials.

---

## Automated QA Test Suite

Built-in automated verification in [`test_runner.js`](test_runner.js) covering **76 unit & integration tests (100% passing)** across 9 suites:

| Suite | Coverage | Tests |
| :--- | :--- | :---: |
| 1. Voucher Engine & Anti-Fraud | Fixed/%, `max_discount` cap, free-item, expiry, single-table lock | 12 |
| 2. Customer Loyalty & Points | VN phone normalization, 4-tier earn rates, point-redemption caps | 21 |
| 3. Combo Management | Group validation, price calculation, KDS splitting, paid-option lock | 9 |
| 4. Audit Log & Integrity | `BILL_SETTLE`, `ORDER_CANCEL`, `ORDER_CANCEL_ITEM`, `TABLE_TRANSFER` | 6 |
| 5. Table Transfer & Tokens | URL token check, live redirect, stale-event prevention | 7 |
| 6. Table Board Filters | 4-filter enforcement & legacy filter fallback | 5 |
| 7. Natural Table Sorting | `A1–A4`, `B1–B4`, `C1–C4` 3-row alignment & multi-digit sorting | 5 |
| 8. Transfer Voucher Continuity | Source purge, destination sync, anti-orphan voucher cleanup | 6 |
| 9. Transfer Customer Continuity | Loyalty account migration, merge handling, anti-orphan cleanup | 5 |
| **Total** | | **76 / 76 PASS** |

---

## Project Structure

```text
QR System/
├── index.html                      # Customer QR Ordering Web App
├── admin.html                      # Cashier POS & Admin Dashboard
├── firestore.rules                 # Firestore Security Rules (immutable logs & bot auth)
├── firebase.json                   # Firebase Hosting, Rewrites & Functions config
├── functions/
│   └── index.js                    # Cloud Functions v2 (SePay webhook, order & auth APIs)
├── sepay-webhook-worker.js         # Cloudflare Worker for SePay Webhook
├── test_runner.js                  # 76 Automated QA Unit & Integration Tests
├── .env.example                    # Environment variables template
└── assets/
    ├── img/                        # Brand SVG/PNG/ICO favicons
    └── js/
        ├── services/               # Core engines (combo, loyalty, voucher)
        ├── admin/                  # Modular POS & Admin modules
        ├── sepay-service.js        # SePay polling & reconciliation service
        └── vietqr-service.js       # VietQR dynamic payment QR generator
```

---

## Setup & Deployment

1. **Configure Environment:**
   Copy `.env.example` to `.env` and set `SEPAY_WEBHOOK_SECRET` (plus Worker secrets if using Cloudflare Workers).
2. **Configure Firebase:**
   Verify your Firebase project ID in `.firebaserc` and hosting/function settings in `firebase.json`.
3. **Run Automated QA Tests:**
   ```bash
   node test_runner.js
   ```
4. **Deploy to Firebase:**
   ```bash
   firebase deploy --only hosting,firestore:rules
   ```

---

## Related Repository

- **Android KDS & Floor Plan App:** [vmhuong/Aurora-Kds-Android](https://github.com/vmhuong/Aurora-Kds-Android)
