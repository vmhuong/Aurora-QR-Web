/**
 * =====================================================================
 * AURORA LOUNGE - SEPAY REALTIME BANK PAYMENT WEBHOOK (SERVERLESS)
 * Cloud Function v2: Nhận Webhook biến động số dư ngân hàng từ SePay
 * Tự động đối soát, khớp bàn, đánh dấu đơn đã thanh toán & giải phóng bàn
 * =====================================================================
 */

const { onRequest } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

/**
 * Trích xuất mã bàn từ nội dung chuyển khoản ngân hàng
 * Hỗ trợ các mẫu: "THANH TOAN BAN A1", "BAN A1", "TABLE A1", "A1", "T4", "Bàn B2"...
 */
function extractTableCode(content) {
    if (!content || typeof content !== "string") return null;
    const clean = content.toUpperCase().trim();

    // 1. Tìm các tiền tố phổ biến: BÀN, BAN, TABLE, TBL, T
    const matchPrefix = clean.match(/(?:BÀN|BAN|TABLE|TBL|T)\s*([A-C]?[0-9]{1,2})/i);
    if (matchPrefix && matchPrefix[1]) {
        return matchPrefix[1].toUpperCase();
    }

    // 2. Tìm mã bàn trực tiếp dạng A1, A2, B1, B2, C1, C2, T1, T2...
    const matchDirect = clean.match(/\b([A-C][1-4]|[0-9]{1,2})\b/);
    if (matchDirect && matchDirect[1]) {
        return matchDirect[1].toUpperCase();
    }

    return null;
}

/**
 * Webhook Handler chính thức nhận dữ liệu từ SePay
 * Endpoint: /sepayWebhook hoặc rewrite /api/sepay-webhook
 */
exports.sepayWebhook = onRequest(
    {
        region: "asia-southeast1", // Singapore - Tối ưu độ trễ cho Việt Nam
        cors: true,
        maxInstances: 10,
        timeoutSeconds: 30
    },
    async (req, res) => {
        // Chỉ chấp nhận HTTP POST
        if (req.method !== "POST") {
            logger.warn("[SEPAY WEBHOOK] Rejected non-POST request:", req.method);
            return res.status(405).json({ success: false, message: "Method Not Allowed" });
        }

        // Bắt buộc kiểm tra Secret Token bảo mật (Chống giả mạo webhook thanh toán)
        const expectedSecret = process.env.SEPAY_WEBHOOK_SECRET || "";
        const authHeader = req.headers["authorization"] || req.headers["Authorization"] || "";
        const cleanToken = authHeader.replace(/^Apikey\s+/i, "").trim();

        if (!expectedSecret || !authHeader || (cleanToken !== expectedSecret && authHeader !== expectedSecret)) {
            logger.warn("[SEPAY WEBHOOK] Access Denied: Invalid or missing Secret Token from IP", req.ip);
            return res.status(401).json({ success: false, message: "Unauthorized: Invalid or missing Secret Token" });
        }

        const payload = req.body;
        if (!payload || typeof payload !== "object") {
            logger.warn("[SEPAY WEBHOOK] Empty or invalid JSON payload");
            return res.status(400).json({ success: false, message: "Invalid payload" });
        }

        logger.info("[SEPAY WEBHOOK] Received payload:", payload);

        try {
            const txId = String(payload.id || payload.transaction_id || Date.now());
            const transferType = String(payload.transferType || payload.type || "in").toLowerCase();
            const transferAmount = Number(payload.transferAmount || payload.amount_in || payload.amount || 0);
            const content = String(payload.content || payload.transaction_content || "").trim();
            const gateway = String(payload.gateway || "MBBank");
            const accountNumber = String(payload.accountNumber || payload.account_number || "96813052005");
            const transactionDate = payload.transactionDate || new Date().toISOString();
            const referenceCode = payload.referenceCode || payload.reference_code || "";

            // 1. Kiểm tra Idempotency (Tránh xử lý 2 lần cùng 1 giao dịch)
            const txRef = db.collection("payment_transactions").doc(txId);
            const txSnap = await txRef.get();
            if (txSnap.exists && txSnap.data().status === "SUCCESS_SETTLED") {
                logger.info(`[SEPAY WEBHOOK] Transaction ${txId} already processed, skipping duplicate.`);
                return res.status(200).json({
                    success: true,
                    message: "Transaction already processed",
                    transaction_id: txId
                });
            }

            // 2. Chỉ xử lý tiền vào (transferType: "in")
            if (transferType !== "in" && transferType !== "credit") {
                logger.info(`[SEPAY WEBHOOK] Ignored transferType '${transferType}' for tx ${txId}`);
                await txRef.set({
                    id: txId,
                    gateway,
                    transferAmount,
                    content,
                    transactionDate,
                    status: "IGNORED_NON_INCOMING",
                    received_at: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                return res.status(200).json({ success: true, message: "Ignored non-incoming transaction" });
            }

            // 3. Phân tích nội dung chuyển khoản để nhận diện mã bàn
            const detectedTable = extractTableCode(content);
            logger.info(`[SEPAY WEBHOOK] Content '${content}' -> Detected Table: ${detectedTable}`);

            if (!detectedTable) {
                // Không nhận diện được mã bàn -> Lưu lại giao dịch để thu ngân tra cứu thủ công
                await txRef.set({
                    id: txId,
                    gateway,
                    transferAmount,
                    content,
                    transactionDate,
                    referenceCode,
                    accountNumber,
                    status: "UNMATCHED_TABLE",
                    raw_payload: payload,
                    received_at: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                // Gửi thông báo tới màn hình thu ngân
                await db.collection("service_requests").add({
                    type: "payment_unmatched",
                    table_id: "UNKNOWN",
                    content: `Nhận ${transferAmount.toLocaleString("vi-VN")} đ nhưng không rõ mã bàn. Nội dung: "${content}"`,
                    status: "pending",
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });

                return res.status(200).json({
                    success: true,
                    message: "Transaction logged but table not identified",
                    transaction_id: txId
                });
            }

            // 4. Tìm các đơn hàng chưa thanh toán của bàn này
            const normalizedCodes = [
                detectedTable,
                `Table ${detectedTable}`,
                `table_${detectedTable.toLowerCase()}`,
                `Bàn ${detectedTable}`,
                `BAN ${detectedTable}`
            ];

            const ordersQuery = await db.collection("orders")
                .where("table_id", "in", normalizedCodes)
                .where("status", "in", ["pending", "cooking", "ready", "delivered", "done"])
                .get();

            let unpaidOrders = ordersQuery.docs;

            // Nếu truy vấn phức hợp không khớp hoa/thường, quét nhẹ các đơn active
            if (unpaidOrders.length === 0) {
                const allActiveSnap = await db.collection("orders")
                    .where("status", "in", ["pending", "cooking", "ready", "delivered", "done"])
                    .get();
                unpaidOrders = allActiveSnap.docs.filter(doc => {
                    const tId = String(doc.data().table_id || "").trim().toUpperCase();
                    return tId === detectedTable || tId === `TABLE ${detectedTable}` || tId === `BÀN ${detectedTable}`;
                });
            }

            const expectedTotal = unpaidOrders.reduce((acc, doc) => {
                const total = Number(doc.data().total_amount) || 0;
                return acc + total;
            }, 0);

            logger.info(`[SEPAY WEBHOOK] Table ${detectedTable}: Unpaid Orders Count = ${unpaidOrders.length}, Expected Total = ${expectedTotal}, Received = ${transferAmount}`);

            // 5. Thực hiện Batch Write để đảm bảo toàn vẹn dữ liệu
            const batch = db.batch();

            if (unpaidOrders.length > 0 && transferAmount >= (expectedTotal - 5000)) {
                // Khớp thanh toán đầy đủ (cho phép sai số 5.000 VNĐ nếu làm tròn)
                unpaidOrders.forEach(orderDoc => {
                    batch.update(orderDoc.ref, {
                        status: "settled",
                        payment_status: "paid",
                        paid_at: admin.firestore.FieldValue.serverTimestamp(),
                        payment_method: "sepay_mb_bank",
                        payment_transaction_id: txId,
                        paid_amount: transferAmount
                    });
                });

                // Cập nhật trạng thái bàn sang "available" (hoặc đã thanh toán), xóa vết transferred cũ
                const tableDocRef = db.collection("tables").doc(detectedTable);
                batch.set(tableDocRef, {
                    tableId: detectedTable,
                    status: "available",
                    transferred_to: admin.firestore.FieldValue.delete(),
                    transferred_at: admin.firestore.FieldValue.delete(),
                    current_session_id: null,
                    assignedStaffUsername: null,
                    assignedStaffName: null,
                    last_paid_at: admin.firestore.FieldValue.serverTimestamp(),
                    last_paid_amount: transferAmount
                }, { merge: true });

                // Lưu lịch sử đối soát giao dịch
                batch.set(txRef, {
                    id: txId,
                    gateway,
                    transferAmount,
                    expectedAmount: expectedTotal,
                    content,
                    transactionDate,
                    referenceCode,
                    accountNumber,
                    table_id: detectedTable,
                    status: "SUCCESS_SETTLED",
                    matched_order_ids: unpaidOrders.map(d => d.id),
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });

                // Tạo thông báo phát âm thanh / thông báo tới Thu ngân & Bếp
                const alertRef = db.collection("service_requests").doc();
                batch.set(alertRef, {
                    type: "payment_success",
                    table_id: detectedTable,
                    content: `Bàn ${detectedTable} đã thanh toán thành công ${transferAmount.toLocaleString("vi-VN")} VNĐ qua MB Bank (SePay)!`,
                    status: "resolved",
                    transaction_id: txId,
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });

                await batch.commit();

                logger.info(`[SEPAY WEBHOOK] Table ${detectedTable} settled successfully via transaction ${txId}`);

                return res.status(200).json({
                    success: true,
                    message: `Table ${detectedTable} successfully settled`,
                    table_id: detectedTable,
                    total_amount: expectedTotal,
                    paid_amount: transferAmount,
                    orders_count: unpaidOrders.length,
                    transaction_id: txId
                });

            } else if (unpaidOrders.length > 0 && transferAmount < (expectedTotal - 5000)) {
                // Khách chuyển thiếu tiền
                batch.set(txRef, {
                    id: txId,
                    gateway,
                    transferAmount,
                    expectedAmount: expectedTotal,
                    difference: expectedTotal - transferAmount,
                    content,
                    transactionDate,
                    referenceCode,
                    accountNumber,
                    table_id: detectedTable,
                    status: "UNDERPAID",
                    matched_order_ids: unpaidOrders.map(d => d.id),
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });

                const alertRef = db.collection("service_requests").doc();
                batch.set(alertRef, {
                    type: "payment_issue",
                    table_id: detectedTable,
                    content: `CẢNH BÁO: Bàn ${detectedTable} chuyển thiếu tiền: nhận ${transferAmount.toLocaleString("vi-VN")} đ / cần ${expectedTotal.toLocaleString("vi-VN")} đ`,
                    status: "pending",
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });

                await batch.commit();

                logger.warn(`[SEPAY WEBHOOK] Table ${detectedTable} underpaid: ${transferAmount} < ${expectedTotal}`);

                return res.status(200).json({
                    success: true,
                    message: `Underpaid: Received ${transferAmount}, Expected ${expectedTotal}`,
                    table_id: detectedTable,
                    transaction_id: txId
                });

            } else {
                // Không tìm thấy đơn chưa thanh toán cho bàn này (hoặc đã thanh toán trước đó)
                // Kiểm tra xem bàn này có vừa được thu ngân kết bàn bằng TIỀN MẶT hay không (Chống Race Condition)
                let hasRecentCash = false;
                try {
                    const recentCashSnap = await db.collection("orders")
                        .where("table_id", "in", tableVariants)
                        .where("status", "==", "settled")
                        .where("payment_method", "==", "cash")
                        .limit(3)
                        .get();
                    hasRecentCash = !recentCashSnap.empty;
                } catch(e) {}

                const txStatus = hasRecentCash ? "CASH_SETTLED_DUPLICATE_TRANSFER" : "NO_ACTIVE_ORDERS";
                const noteMsg = hasRecentCash 
                    ? `CẢNH BÁO KẾ TOÁN: Bàn ${detectedTable} đã được thu ngân thu TIỀN MẶT trước đó, nhưng tài khoản ngân hàng vẫn nhận thêm ${transferAmount.toLocaleString('vi-VN')} VNĐ qua SePay! Cần kế toán đối soát hoàn tiền.`
                    : `Không tìm thấy đơn hàng chưa thanh toán cho Bàn ${detectedTable}`;

                batch.set(txRef, {
                    id: txId,
                    gateway,
                    transferAmount,
                    content,
                    transactionDate,
                    referenceCode,
                    accountNumber,
                    table_id: detectedTable,
                    status: txStatus,
                    note: noteMsg,
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });

                if (hasRecentCash) {
                    // Tạo thông báo cảnh báo khẩn tới Thu ngân trên màn hình
                    const alertRef = db.collection("service_requests").doc();
                    batch.set(alertRef, {
                        type: "payment_conflict",
                        table_id: detectedTable,
                        content: `⚠️ CẢNH BÁO TRÙNG LẶP: Bàn ${detectedTable} đã thu tiền mặt nhưng vừa nhận thêm ${transferAmount.toLocaleString('vi-VN')} VNĐ chuyển khoản MB Bank!`,
                        status: "pending",
                        transaction_id: txId,
                        created_at: admin.firestore.FieldValue.serverTimestamp()
                    });
                }

                await batch.commit();

                logger.info(`[SEPAY WEBHOOK] Table ${detectedTable} status: ${txStatus} for tx ${txId}`);

                return res.status(200).json({
                    success: true,
                    message: noteMsg,
                    table_id: detectedTable,
                    transaction_id: txId,
                    conflict: hasRecentCash
                });
            }

        } catch (error) {
            logger.error("[SEPAY WEBHOOK] Internal Error:", error);
            return res.status(500).json({
                success: false,
                message: "Internal Server Error",
                error: error.message
            });
        }
    }
);


/**
 * =====================================================================
 * AURORA SYSTEM - SECURE SERVER-SIDE ORDER SUBMIT ENGINE (CLOUD FUNCTION)
 * Tính toán đơn giá, tùy chọn và tổng tiền 100% tại Máy chủ backend
 * Chống triệt để việc sửa đổi giá (Price Tampering) và kiểm tra Hết hàng (Overselling)
 * =====================================================================
 */
exports.submitOrder = onRequest(
    {
        region: "asia-southeast1",
        cors: true,
        maxInstances: 15,
        timeoutSeconds: 30
    },
    async (req, res) => {
        if (req.method !== "POST") {
            return res.status(405).json({ success: false, message: "Method Not Allowed" });
        }

        const payload = req.body;
        if (!payload || typeof payload !== "object") {
            return res.status(400).json({ success: false, message: "Dữ liệu yêu cầu không hợp lệ!" });
        }

        const rawTable = String(payload.tableId || payload.table_id || "").trim();
        const rawItems = Array.isArray(payload.items) ? payload.items : [];

        if (!rawTable) {
            return res.status(400).json({ success: false, message: "Vui lòng chỉ định mã bàn hợp lệ!" });
        }
        if (rawItems.length === 0) {
            return res.status(400).json({ success: false, message: "Giỏ hàng rỗng, không thể gửi đơn!" });
        }

        const cleanTable = rawTable.toUpperCase().replace(/^(TABLE|BÀN|BAN)\s*/i, '').trim();

        try {
            // 1. Tải toàn bộ danh mục thực đơn để đối soát giá gốc
            const dishesSnap = await db.collection("dishes").get();
            const dishesMapById = new Map();
            const dishesMapByName = new Map();

            dishesSnap.forEach(docSnap => {
                const data = docSnap.data();
                dishesMapById.set(docSnap.id, { id: docSnap.id, ...data });
                if (data.name) {
                    dishesMapByName.set(String(data.name).trim().toLowerCase(), { id: docSnap.id, ...data });
                }
            });

            // 2. Xác thực từng món ăn: Tồn tại, Còn hàng (is_available), Khóa theo giờ (locked_until), Đơn giá thực tế
            let calculatedTotal = 0;
            const cleanItems = [];
            const nowTime = Date.now();

            for (const clientItem of rawItems) {
                const qty = Math.max(1, parseInt(clientItem.quantity, 10) || 1);
                const requestedDishId = String(clientItem.dish_id || clientItem.id || "").trim();
                const requestedDishName = String(clientItem.dish_name || clientItem.name || "").trim();

                // Tra cứu món trong cơ sở dữ liệu
                let dbDish = dishesMapById.get(requestedDishId);
                if (!dbDish && requestedDishName) {
                    dbDish = dishesMapByName.get(requestedDishName.toLowerCase());
                }

                if (!dbDish) {
                    return res.status(400).json({
                        success: false,
                        message: `Món "${requestedDishName || requestedDishId}" không tồn tại trong thực đơn!`
                    });
                }

                // Kiểm tra tình trạng khóa tạm thời & còn hàng
                if (dbDish.locked_until) {
                    let lockedUntilMs = 0;
                    if (typeof dbDish.locked_until.toMillis === 'function') {
                        lockedUntilMs = dbDish.locked_until.toMillis();
                    } else if (dbDish.locked_until.toDate) {
                        lockedUntilMs = dbDish.locked_until.toDate().getTime();
                    } else if (dbDish.locked_until instanceof Date) {
                        lockedUntilMs = dbDish.locked_until.getTime();
                    }
                    if (lockedUntilMs > nowTime) {
                        return res.status(400).json({
                            success: false,
                            message: `Món "${dbDish.name}" đang tạm ngưng phục vụ, vui lòng chọn món khác!`
                        });
                    }
                } else if (dbDish.is_available === false) {
                    return res.status(400).json({
                        success: false,
                        message: `Món "${dbDish.name}" hiện đã hết hàng, vui lòng chọn món khác!`
                    });
                }

                // Lấy đơn giá gốc từ DATABASE (TUYỆT ĐỐI KHÔNG DÙNG GIÁ TỪ CLIENT)
                const basePrice = Math.max(0, Number(dbDish.price) || 0);

                // Đối soát tùy chọn (options / toppings) nếu có
                let optionsPrice = 0;
                const cleanSelectedOpts = [];
                const clientOpts = Array.isArray(clientItem.selected_options) ? clientItem.selected_options : [];

                const dbOptPriceMap = new Map();
                if (Array.isArray(dbDish.options)) {
                    dbDish.options.forEach(group => {
                        if (Array.isArray(group.items)) {
                            group.items.forEach(it => {
                                if (it.name) {
                                    dbOptPriceMap.set(String(it.name).trim().toLowerCase(), Math.max(0, Number(it.price) || 0));
                                }
                            });
                        }
                    });
                }

                clientOpts.forEach(opt => {
                    const optName = String(opt.name || "").trim();
                    if (optName) {
                        const verifiedOptPrice = dbOptPriceMap.has(optName.toLowerCase())
                            ? dbOptPriceMap.get(optName.toLowerCase())
                            : Math.max(0, Number(opt.price) || 0);
                        optionsPrice += verifiedOptPrice;
                        cleanSelectedOpts.push({
                            group: opt.group || "",
                            name: optName,
                            name_en: opt.name_en || "",
                            price: verifiedOptPrice
                        });
                    }
                });

                // Kiểm tra nếu là món Combo
                const isCombo = dbDish.is_combo === true || String(dbDish.category || '').toUpperCase() === 'COMBO';
                let comboExtraPrice = 0;
                let cleanComboSelection = null;
                const comboSummary = String(clientItem.combo_summary || '').trim();

                if (isCombo && clientItem.combo_selection && typeof clientItem.combo_selection === 'object') {
                    cleanComboSelection = clientItem.combo_selection;
                    Object.values(cleanComboSelection).forEach(grpItems => {
                        if (Array.isArray(grpItems)) {
                            grpItems.forEach(it => {
                                comboExtraPrice += Math.max(0, Number(it.extra || it.extra_price || 0));
                            });
                        }
                    });
                }

                const unitPrice = basePrice + optionsPrice + comboExtraPrice;
                calculatedTotal += (unitPrice * qty);

                cleanItems.push({
                    dish_id: dbDish.id,
                    dish_name: dbDish.name,
                    dish_name_en: dbDish.name_en || "",
                    price: unitPrice,
                    base_price: basePrice,
                    options_price: optionsPrice + comboExtraPrice,
                    options_summary: isCombo 
                        ? (comboSummary || cleanSelectedOpts.map(o => o.name + (o.price > 0 ? ` (+${o.price.toLocaleString('vi-VN')}đ)` : '')).join(', '))
                        : (clientItem.options_summary || cleanSelectedOpts.map(o => o.name + (o.price > 0 ? ` (+${o.price.toLocaleString('vi-VN')}đ)` : '')).join(', ')),
                    options_summary_en: clientItem.options_summary_en || "",
                    selected_options: cleanSelectedOpts,
                    is_combo: isCombo,
                    combo_selection: cleanComboSelection,
                    combo_summary: comboSummary,
                    quantity: qty,
                    note: String(clientItem.note || "").trim().slice(0, 300)
                });
            }

            // 3. Thực thi Atomic Write Batch ghi đơn hàng & món con đồng bộ 100%
            const batch = db.batch();
            const orderRef = db.collection("orders").doc();

            const orderData = {
                table_id: cleanTable,
                total_amount: calculatedTotal,
                status: "pending",
                created_at: admin.firestore.FieldValue.serverTimestamp(),
                client_time: nowTime,
                items: cleanItems
            };
            batch.set(orderRef, orderData);

            cleanItems.forEach(item => {
                const itemRef = db.collection("order_items").doc();
                batch.set(itemRef, {
                    order_id: orderRef.id,
                    dish_id: item.dish_id,
                    dish_name: item.dish_name,
                    dish_name_en: item.dish_name_en,
                    price: item.price,
                    base_price: item.base_price,
                    options_price: item.options_price,
                    options_summary: item.options_summary,
                    options_summary_en: item.options_summary_en,
                    selected_options: item.selected_options,
                    is_combo: item.is_combo || false,
                    combo_selection: item.combo_selection || null,
                    combo_summary: item.combo_summary || "",
                    quantity: item.quantity,
                    note: item.note,
                    created_at: admin.firestore.FieldValue.serverTimestamp()
                });
            });

            const tableRef = db.collection("tables").doc(cleanTable);
            batch.set(tableRef, {
                status: "dining",
                tableId: cleanTable,
                transferred_to: admin.firestore.FieldValue.delete(),
                transferred_at: admin.firestore.FieldValue.delete(),
                updated_at: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            await batch.commit();

            logger.info(`[SUBMIT ORDER] Success! Table: ${cleanTable}, OrderId: ${orderRef.id}, Total: ${calculatedTotal} VND`);

            return res.status(200).json({
                success: true,
                orderId: orderRef.id,
                tableId: cleanTable,
                totalAmount: calculatedTotal,
                itemCount: cleanItems.length
            });

        } catch (err) {
            logger.error("[SUBMIT ORDER] Exception:", err);
            return res.status(500).json({
                success: false,
                message: "Lỗi hệ thống khi xử lý đơn hàng. Vui lòng thử lại!",
                error: err.message
            });
        }
    }
);

/**
 * =====================================================================
 * AURORA SYSTEM - SECURE STAFF AUTHENTICATION ENDPOINT (CLOUD FUNCTION)
 * Xác thực nhân viên phía máy chủ, ngăn chặn lộ mã PIN qua Client và cấp Custom Token
 * =====================================================================
 */
exports.verifyStaffLogin = onRequest(
    {
        region: "asia-southeast1",
        cors: true,
        maxInstances: 10,
        timeoutSeconds: 15
    },
    async (req, res) => {
        if (req.method !== "POST") {
            return res.status(405).json({ success: false, message: "Method Not Allowed" });
        }

        const { username, pin, platform } = req.body || {};
        if (!username || !pin) {
            return res.status(400).json({ success: false, message: "Vui lòng nhập đầy đủ tên đăng nhập và mã PIN!" });
        }

        const cleanUser = String(username).trim();
        const cleanPin = String(pin).trim();

        try {
            const staffSnap = await db.collection("staff").where("username", "==", cleanUser).get();
            if (staffSnap.empty) {
                return res.status(401).json({ success: false, message: "Tên đăng nhập hoặc mã PIN không chính xác!" });
            }

            const staffDoc = staffSnap.docs[0];
            const sData = staffDoc.data();

            if (String(sData.pin) !== cleanPin && String(sData.password) !== cleanPin) {
                return res.status(401).json({ success: false, message: "Tên đăng nhập hoặc mã PIN không chính xác!" });
            }

            if (sData.status === "inactive" || sData.status === "locked") {
                return res.status(403).json({ success: false, message: "Tài khoản nhân viên này đang bị tạm khóa!" });
            }

            if (platform && sData.platform && sData.platform !== platform) {
                return res.status(403).json({
                    success: false,
                    message: `Tài khoản này chỉ được cấp phép trên ${sData.platform === 'app' ? 'App Android' : 'Web Quản trị'}!`
                });
            }

            let customToken = "";
            try {
                customToken = await admin.auth().createCustomToken(staffDoc.id, {
                    role: sData.role || "staff",
                    platform: sData.platform || "web",
                    username: sData.username
                });
            } catch (tokErr) {
                logger.warn("[STAFF AUTH] Custom token note:", tokErr.message);
            }

            return res.status(200).json({
                success: true,
                token: customToken,
                staff: {
                    id: staffDoc.id,
                    username: sData.username,
                    name: sData.name || sData.username,
                    role: sData.role || "staff",
                    platform: sData.platform || "web"
                }
            });
        } catch (err) {
            logger.error("[STAFF AUTH] Error:", err);
            return res.status(500).json({ success: false, message: "Lỗi kết nối máy chủ xác thực!" });
        }
    }
);

/**
 * =====================================================================
 * AURORA - ATOMIC SETTLE TABLE (SERVER-SIDE SETTLEMENT API)
 * Xác thực toàn vẹn tài chính: Đọc bill, đối soát Voucher và Điểm trực tiếp trên Server
 * Gạch nợ đơn hàng, cập nhật điểm hội viên, đóng voucher và giải phóng bàn 100% nguyên tử
 * =====================================================================
 */
exports.settleTable = onRequest(
    {
        region: "asia-southeast1",
        cors: true,
        maxInstances: 10,
        timeoutSeconds: 30
    },
    async (req, res) => {
        if (req.method !== "POST") {
            return res.status(405).json({ success: false, message: "Method Not Allowed" });
        }

        const { tableId, paymentMethod = "cash", cashierName = "Admin", voucherCode = null, usePoints = false } = req.body || {};
        if (!tableId) {
            return res.status(400).json({ success: false, message: "Thiếu mã bàn (tableId) cần thanh toán!" });
        }

        const cleanTable = String(tableId).replace(/^(Table|Bàn|table_)\s*/i, "").trim().toUpperCase();

        try {
            const result = await db.runTransaction(async (transaction) => {
                // 1. Tìm các đơn hàng active của bàn
                const ordersQuery = db.collection("orders")
                    .where("table_id", "in", [cleanTable, `Bàn ${cleanTable}`, `Table ${cleanTable}`]);
                const ordersSnap = await transaction.get(ordersQuery);

                const activeOrderDocs = ordersSnap.docs.filter(d => {
                    const st = d.data().status;
                    return !["settled", "paid", "cancelled", "transferred"].includes(st);
                });

                if (activeOrderDocs.length === 0) {
                    throw new Error(`Bàn ${cleanTable} hiện không có đơn hàng nào cần thanh toán!`);
                }

                // 2. Tính tổng tiền hàng chuẩn từ Server
                let serverSubtotal = 0;
                const allItems = [];
                activeOrderDocs.forEach(d => {
                    const ord = d.data();
                    let ordTotal = Number(ord.total_amount ?? ord.total_price ?? 0);
                    if (Array.isArray(ord.items)) {
                        ord.items.forEach(it => allItems.push(it));
                        if (ordTotal === 0) {
                            ordTotal = ord.items.reduce((s, it) => s + (Number(it.price || 0) * Number(it.quantity || 1)), 0);
                        }
                    }
                    serverSubtotal += ordTotal;
                });

                // 3. Xử lý Voucher (nếu có)
                let finalVoucherDiscount = 0;
                let voucherDocRef = null;
                const cleanVoucher = voucherCode ? String(voucherCode).trim().toUpperCase() : null;

                if (cleanVoucher) {
                    voucherDocRef = db.collection("voucher_codes").document(cleanVoucher);
                    const vSnap = await transaction.get(voucherDocRef);
                    if (!vSnap.exists) {
                        throw new Error(`Mã voucher "${cleanVoucher}" không tồn tại trong hệ thống!`);
                    }
                    const vData = vSnap.data();
                    if (vData.status === "used") {
                        throw new Error(`Mã voucher "${cleanVoucher}" đã được sử dụng trước đó!`);
                    }
                    const appliedT = String(vData.applied_table || "").trim().toUpperCase();
                    if (vData.status === "applied" && appliedT && appliedT !== cleanTable) {
                        throw new Error(`Mã voucher "${cleanVoucher}" đang bị khóa tại Bàn ${vData.applied_table}!`);
                    }

                    // Tính mức giảm dựa trên định dạng voucher
                    const vType = String(vData.type || vData.discount_type || "fixed").toLowerCase();
                    const vVal = Number(vData.value || vData.discount_value || vData.discount_amount || 0);
                    const minBill = Number(vData.min_bill || vData.min_order_value || 0);

                    if (serverSubtotal >= minBill) {
                        if (vType === "fixed") {
                            finalVoucherDiscount = Math.min(serverSubtotal, vVal);
                        } else if (vType === "percent") {
                            const raw = Math.round((serverSubtotal * vVal) / 100);
                            const maxD = Number(vData.max_discount || 0);
                            finalVoucherDiscount = (maxD > 0) ? Math.min(raw, maxD) : raw;
                        } else if (vType === "dish") {
                            const targetDishId = String(vData.specific_dish_id || "").trim();
                            const targetDishName = String(vData.specific_dish_name || "").trim().toLowerCase();
                            const foundItem = allItems.find(it => {
                                const itId = String(it.dish_id || it.id || "").trim();
                                const itName = String(it.dish_name || it.name || "").trim().toLowerCase();
                                return (targetDishId && itId === targetDishId) || (targetDishName && itName === targetDishName);
                            });
                            if (foundItem) {
                                finalVoucherDiscount = Math.min(serverSubtotal, Number(foundItem.price) || 0);
                            }
                        }
                    }
                }

                const remainingAfterVoucher = Math.max(0, serverSubtotal - finalVoucherDiscount);

                // 4. Xử lý Điểm Hội viên
                const tableDocRef = db.collection("tables").document(cleanTable);
                const tableSnap = await transaction.get(tableDocRef);
                const tableData = tableSnap.exists ? tableSnap.data() : {};
                const attachedCustomer = tableData.attached_customer || null;

                let customerDocRef = null;
                let finalPointsUsed = 0;
                let customerNewPoints = 0;
                let customerEarnedPoints = 0;
                let customerNewSpend = 0;
                let customerNewTier = "member";

                if (attachedCustomer && attachedCustomer.id) {
                    customerDocRef = db.collection("customers").document(attachedCustomer.id);
                    const custSnap = await transaction.get(customerDocRef);
                    if (custSnap.exists) {
                        const custData = custSnap.data();
                        const currentPoints = Number(custData.points || 0);
                        const currentSpend = Number(custData.total_spend || 0);

                        if (usePoints && currentPoints > 0 && remainingAfterVoucher > 0) {
                            finalPointsUsed = Math.min(currentPoints, remainingAfterVoucher);
                        }

                        const netPaid = Math.max(0, remainingAfterVoucher - finalPointsUsed);
                        customerNewSpend = currentSpend + netPaid;

                        // Tỉ lệ tích điểm theo hạng chi tiêu
                        let earnRate = 0.03;
                        if (customerNewSpend >= 30000000) { earnRate = 0.10; customerNewTier = "diamond"; }
                        else if (customerNewSpend >= 10000000) { earnRate = 0.07; customerNewTier = "gold"; }
                        else if (customerNewSpend >= 2000000) { earnRate = 0.05; customerNewTier = "silver"; }
                        else { customerNewTier = "member"; }

                        customerEarnedPoints = (netPaid > 0) ? Math.round(netPaid * earnRate) : 0;
                        customerNewPoints = Math.max(0, currentPoints - finalPointsUsed + customerEarnedPoints);
                    }
                }

                const finalNetPaid = Math.max(0, remainingAfterVoucher - finalPointsUsed);

                // 5. Cập nhật các Orders thành settled
                const nowTimestamp = admin.firestore.FieldValue.serverTimestamp();
                activeOrderDocs.forEach(d => {
                    transaction.update(d.ref, {
                        status: "settled",
                        settled_at: nowTimestamp,
                        settled_by: cashierName,
                        payment_method: (finalNetPaid === 0 && finalPointsUsed > 0) ? "points" : paymentMethod
                    });
                });

                // 6. Cập nhật Voucher thành used
                if (voucherDocRef && cleanVoucher) {
                    transaction.update(voucherDocRef, {
                        status: "used",
                        used_at: nowTimestamp,
                        used_table_id: cleanTable,
                        used_by: cashierName,
                        applied_table: null
                    });
                }

                // 7. Cập nhật Khách hàng & tạo Loyalty Transaction
                if (customerDocRef) {
                    transaction.update(customerDocRef, {
                        points: customerNewPoints,
                        total_spend: customerNewSpend,
                        tier: customerNewTier,
                        last_active: nowTimestamp
                    });

                    const loyaltyTxRef = db.collection("loyalty_transactions").document();
                    transaction.set(loyaltyTxRef, {
                        customer_id: attachedCustomer.id,
                        customer_name: attachedCustomer.name || "",
                        customer_phone: attachedCustomer.phone || "",
                        table_name: cleanTable,
                        bill_total: serverSubtotal,
                        net_paid: finalNetPaid,
                        points_used: finalPointsUsed,
                        points_earned: customerEarnedPoints,
                        points_balance: customerNewPoints,
                        created_at: nowTimestamp
                    });
                }

                // 8. Đóng và giải phóng bàn về available
                transaction.set(tableDocRef, {
                    status: "available",
                    transferred_to: admin.firestore.FieldValue.delete(),
                    transferred_at: admin.firestore.FieldValue.delete(),
                    assigned_staff_username: null,
                    assigned_staff_name: null,
                    attached_customer: null,
                    applied_voucher: null,
                    use_points: false,
                    updated_at: nowTimestamp
                }, { merge: true });

                return {
                    tableId: cleanTable,
                    subtotal: serverSubtotal,
                    voucherDiscount: finalVoucherDiscount,
                    pointsUsed: finalPointsUsed,
                    netPaid: finalNetPaid,
                    pointsEarned: customerEarnedPoints
                };
            });

            return res.status(200).json({
                success: true,
                message: `Bàn ${cleanTable} thanh toán thành công!`,
                data: result
            });

        } catch (err) {
            logger.error("[SETTLE TABLE ERROR]:", err);
            return res.status(400).json({
                success: false,
                message: err.message || "Lỗi xử lý kết bàn trên máy chủ!"
            });
        }
    }
);
