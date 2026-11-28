# Aurora Lounge - QR Table Ordering & Restaurant POS

Real-time QR Table Ordering & Restaurant POS Web App built with HTML5, Tailwind CSS, modular JavaScript, Firebase (Firestore, Auth, Cloud Functions, Hosting), and SePay bank transfer webhook integration.

## Key Features
- **Customer QR Ordering (`index.html`)**: Table-scoped digital menu with token validation, smart combo selection (locks paid add-ons), voucher application, and real-time order tracking.
- **Admin & Cashier POS (`admin.html`)**: 3-row table floor plan (`A1–C4`), bill settlement, live table transfer with session continuity, combo/menu/voucher management, 4-tier customer loyalty, SHA-256 PIN staff auth, and immutable audit logs.
- **Serverless Payment Webhook (`functions/index.js`)**: Automated SePay MB Bank transfer verification and table settlement via Cloud Functions v2.
- **Automated QA Suite (`test_runner.js`)**: 76 unit & integration tests covering voucher anti-fraud, loyalty points, combo engine, table sorting/filtering, table transfers, and audit logs.

## Setup & Deployment
1. Configure Firebase in `.firebaserc` and `firebase.json`.
2. Copy `.env.example` to `.env` (and set `SEPAY_WEBHOOK_SECRET` in Firebase Functions / Worker environment).
3. Run the automated QA test suite:
   ```bash
   node test_runner.js
   ```
4. Deploy to Firebase Hosting & Firestore Rules:
   ```bash
   firebase deploy --only hosting,firestore:rules
   ```
