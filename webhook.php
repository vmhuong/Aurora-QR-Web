<?php
// =====================================================================
// AURORA LOUNGE - SEPAY REALTIME BANK PAYMENT WEBHOOK (PHP / APACHE)
// Nhận Webhook HTTP POST trực tiếp từ SePay khi có biến động số dư MB Bank
// Tự động đối soát, khớp bàn, đánh dấu đơn đã thanh toán & giải phóng bàn
// =====================================================================

header('Content-Type: application/json; charset=utf-8');

// Chỉ chấp nhận POST
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'message' => 'Method Not Allowed']);
    exit;
}

// Kiểm tra Secret Token bảo mật nếu đã cấu hình (SePay gửi header Authorization: Apikey <TOKEN>)
$authHeader = isset($_SERVER['HTTP_AUTHORIZATION']) ? $_SERVER['HTTP_AUTHORIZATION'] : (isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION']) ? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] : '');
$expectedSecret = getenv('SEPAY_WEBHOOK_SECRET') ?: '';
if (!empty($expectedSecret)) {
    if (empty($authHeader)) {
        http_response_code(401);
        echo json_encode(['success' => false, 'message' => 'Unauthorized: Missing Authorization Header']);
        exit;
    }
    $cleanToken = trim(str_ireplace('Apikey', '', $authHeader));
    if ($cleanToken !== $expectedSecret && $authHeader !== $expectedSecret) {
        http_response_code(401);
        echo json_encode(['success' => false, 'message' => 'Unauthorized: Invalid API Token']);
        exit;
    }
}

// Đọc payload từ SePay
$rawPayload = file_get_contents('php://input');
if (empty($rawPayload)) {
    http_response_code(400);
    echo json_encode(['success' => false, 'message' => 'Empty payload']);
    exit;
}

$data = json_decode($rawPayload, true);
if (!$data) {
    http_response_code(400);
    echo json_encode(['success' => false, 'message' => 'Invalid JSON']);
    exit;
}

// Ghi log giao dịch để đối soát
$logFile = __DIR__ . '/sepay_webhook.log';
$logEntry = date('Y-m-d H:i:s') . ' | ' . $rawPayload . PHP_EOL;
@file_put_contents($logFile, $logEntry, FILE_APPEND);

$transferType = isset($data['transferType']) ? strtolower($data['transferType']) : 'in';
$amount = isset($data['transferAmount']) ? (int)$data['transferAmount'] : (isset($data['amount_in']) ? (int)$data['amount_in'] : 0);
$content = isset($data['content']) ? strtoupper($data['content']) : (isset($data['transaction_content']) ? strtoupper($data['transaction_content']) : '');
$txId = isset($data['id']) ? (string)$data['id'] : (string)time();
$gateway = isset($data['gateway']) ? $data['gateway'] : 'MBBank';
$accountNumber = isset($data['accountNumber']) ? $data['accountNumber'] : '96813052005';

if ($transferType !== 'in' && $transferType !== 'credit') {
    http_response_code(200);
    echo json_encode(['success' => true, 'message' => 'Ignored non-incoming transfer', 'transaction_id' => $txId]);
    exit;
}

// 1. Trích xuất mã bàn từ nội dung chuyển khoản
function extractTableCode($text) {
    if (empty($text)) return null;
    $clean = strtoupper(trim($text));
    if (preg_match('/(?:BÀN|BAN|TABLE|TBL|T)\s*([A-C]?[0-9]{1,2})/i', $clean, $m)) {
        return strtoupper($m[1]);
    }
    if (preg_match('/\b([A-C][1-4]|[0-9]{1,2})\b/', $clean, $m)) {
        return strtoupper($m[1]);
    }
    return null;
}

$tableCode = extractTableCode($content);
$apiKey = 'AIzaSyA6W56JWU_U54KSQQwFzJd-iZl3CF9I_Jk';
$projectId = 'qr-ordering-system-1b7d4';

// 2. Tra cứu đơn hàng trên Firestore REST API
$ordersUrl = "https://firestore.googleapis.com/v1/projects/{$projectId}/databases/(default)/documents/orders?key={$apiKey}";
$ch = curl_init($ordersUrl);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
curl_setopt($ch, CURLOPT_TIMEOUT, 10);
$ordersResp = curl_exec($ch);
curl_close($ch);

$ordersData = json_decode($ordersResp, true);
$unpaidOrders = [];
$expectedTotal = 0;

if ($tableCode && isset($ordersData['documents'])) {
    foreach ($ordersData['documents'] as $doc) {
        $fields = isset($doc['fields']) ? $doc['fields'] : [];
        $docTable = isset($fields['table_id']['stringValue']) ? strtoupper(trim($fields['table_id']['stringValue'])) : '';
        $docStatus = isset($fields['status']['stringValue']) ? strtolower(trim($fields['status']['stringValue'])) : '';
        $docAmount = isset($fields['total_amount']['doubleValue']) ? (double)$fields['total_amount']['doubleValue'] : (isset($fields['total_amount']['integerValue']) ? (int)$fields['total_amount']['integerValue'] : 0);

        $normalizedTable = str_replace(['TABLE ', 'BÀN ', 'BAN ', 'TABLE_'], '', $docTable);

        if ($normalizedTable === $tableCode && in_array($docStatus, ['pending', 'cooking', 'ready', 'delivered', 'done'])) {
            $unpaidOrders[] = [
                'name' => $doc['name'],
                'amount' => $docAmount
            ];
            $expectedTotal += $docAmount;
        }
    }
}

// 3. Nếu khớp số tiền, cập nhật trạng thái đơn thành paid
$settled = false;
if (!empty($unpaidOrders) && $amount >= ($expectedTotal - 5000)) {
    foreach ($unpaidOrders as $uOrder) {
        $patchUrl = "https://firestore.googleapis.com/v1/" . $uOrder['name'] . "?updateMask.fieldPaths=status&updateMask.fieldPaths=payment_status&updateMask.fieldPaths=paid_at&updateMask.fieldPaths=payment_method&updateMask.fieldPaths=payment_transaction_id&key={$apiKey}";
        $patchBody = json_encode([
            'fields' => [
                'status' => ['stringValue' => 'settled'],
                'payment_status' => ['stringValue' => 'paid'],
                'paid_at' => ['timestampValue' => gmdate("Y-m-d\TH:i:s\Z")],
                'payment_method' => ['stringValue' => 'sepay_mb_bank'],
                'payment_transaction_id' => ['stringValue' => $txId]
            ]
        ]);
        $ch = curl_init($patchUrl);
        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PATCH');
        curl_setopt($ch, CURLOPT_POSTFIELDS, $patchBody);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
        curl_setopt($ch, CURLOPT_TIMEOUT, 5);
        curl_exec($ch);
        curl_close($ch);
    }

    // Cập nhật trạng thái bàn sang available
    $tableUrl = "https://firestore.googleapis.com/v1/projects/{$projectId}/databases/(default)/documents/tables/{$tableCode}?updateMask.fieldPaths=status&key={$apiKey}";
    $tableBody = json_encode([
        'fields' => [
            'status' => ['stringValue' => 'available']
        ]
    ]);
    $ch = curl_init($tableUrl);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PATCH');
    curl_setopt($ch, CURLOPT_POSTFIELDS, $tableBody);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_TIMEOUT, 5);
    curl_exec($ch);
    curl_close($ch);

    $settled = true;
}

// 4. Lưu lại lịch sử giao dịch vào payment_transactions trên Firestore
$txUrl = "https://firestore.googleapis.com/v1/projects/{$projectId}/databases/(default)/documents/payment_transactions/{$txId}?key={$apiKey}";
$txBody = json_encode([
    'fields' => [
        'id' => ['stringValue' => $txId],
        'gateway' => ['stringValue' => $gateway],
        'transferAmount' => ['integerValue' => (string)$amount],
        'expectedAmount' => ['integerValue' => (string)$expectedTotal],
        'content' => ['stringValue' => $content],
        'table_id' => ['stringValue' => $tableCode ? $tableCode : 'UNKNOWN'],
        'status' => ['stringValue' => $settled ? 'SUCCESS_SETTLED' : (!empty($unpaidOrders) ? 'UNDERPAID' : 'NO_ACTIVE_ORDERS')],
        'settled' => ['booleanValue' => $settled],
        'created_at' => ['timestampValue' => gmdate("Y-m-d\TH:i:s\Z")]
    ]
]);
$ch = curl_init($txUrl);
curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PATCH');
curl_setopt($ch, CURLOPT_POSTFIELDS, $txBody);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
curl_setopt($ch, CURLOPT_TIMEOUT, 5);
curl_exec($ch);
curl_close($ch);

// Trả về JSON thành công cho SePay
http_response_code(200);
echo json_encode([
    'success' => true,
    'message' => $settled ? "Bàn {$tableCode} đã được tự động thanh toán & giải phóng bàn" : "Webhook processed successfully",
    'table_id' => $tableCode,
    'transfer_amount' => $amount,
    'expected_amount' => $expectedTotal,
    'settled' => $settled,
    'transaction_id' => $txId
]);
