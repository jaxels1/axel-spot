package com.jaxels.spot;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;

/**
 * Home Assistant's Bluetooth proxy (lib/esphome.mjs): the Spot scans for Bluetooth LE advertisements only while a Home
 * Assistant listens through it. Every few seconds this asks the brain (POST /api/bluetooth/heard) whether to scan;
 * while scanning it sends what it heard about twice a second, and the answer says whether to go on.
 * Android 11 gives scan results only to apps with the location permission, with location on, so a problem is passed
 * on in plain words for Settings. Android turns scans of over 30 minutes into ones that hear almost nothing, so it is
 * started again every 25 minutes.
 * The scan uses one empty filter: Android stops unfiltered scans while the screen is off. If Bluetooth restarts within
 * a minute of a scan starting, the proxy stops for six hours rather than restarting it over and over.
 *
 * Only where Android offers Bluetooth LE (the android.hardware.bluetooth_le feature) does the brain offer the proxy to
 * Home Assistant at all (able, in each message). The Spot's LineageOS 18.1 leaves the feature out, and for good reason:
 * its Broadcom vendor library puts the BCM43569A2 in UART sleep mode with no way to wake it, so the first command after
 * a quiet spell (a scan's, every time) is lost and Bluetooth restarts. The flash zip of 0.5.7 or newer turns that sleep
 * mode off (installer/bluetooth-vendor.patch) and only then declares the feature; without it nothing is scanned.
 * Connections Home Assistant borrows are BleGatt's; connect, in each message, says whether it lends them.
 */
final class BleProxy {
    private static final long ASK_EVERY_MS = 5_000, SEND_EVERY_MS = 500, RESTART_EVERY_MS = 25 * 60_000;
    private static final int MOST_WAITING = 400;
    private static final long CRASH_WINDOW_MS = 60_000, AFTER_CRASH_MS = 6 * 3_600_000L;
    private static volatile long scanStartedAt, crashedAt;
    private static Thread thread;
    private static volatile boolean stopping, failed;
    private static final Object waitingLock = new Object();
    private static JSONArray waiting = new JSONArray();
    private static volatile String problem = "";
    private static BluetoothLeScanner androidScanner;

    private static final ScanCallback HEARD = new ScanCallback() {
        @Override public void onScanResult(int callbackType, ScanResult result) { keep(result); }
        @Override public void onBatchScanResults(List<ScanResult> results) { for (ScanResult result : results) keep(result); }
        @Override public void onScanFailed(int errorCode) {
            problem = "Android's Bluetooth scan failed (error " + errorCode + "). Turning Bluetooth off and on again may help.";
            failed = true;
            Log.w(HomeActivity.TAG, "ble scan failed " + errorCode);
        }
    };

    private BleProxy() { }

    static synchronized void start(Context context) {
        if (thread != null && thread.isAlive()) return;
        stopping = false;
        Context app = context.getApplicationContext();
        thread = new Thread(() -> run(app), "jaxels-bluetooth");
        thread.setDaemon(true);
        thread.start();
    }

    static synchronized void stop() {
        stopping = true;
        if (thread != null) thread.interrupt();
        thread = null;
    }

    private static void run(Context context) {
        boolean scanning = false;
        long startedAt = 0, tryAgainAt = 0;
        while (!stopping) {
            boolean wanted;
            JSONArray batch;
            synchronized (waitingLock) { batch = waiting; waiting = new JSONArray(); }
            try { wanted = ask(context, batch, scanning, able(context)); }
            catch (Exception e) { wanted = false; }
            long now = System.currentTimeMillis();
            // Bluetooth went off soon after a scan started: taken as the scan's doing (see above).
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (scanning && now - scanStartedAt < CRASH_WINDOW_MS && (adapter == null || adapter.getState() != BluetoothAdapter.STATE_ON)) {
                crashedAt = now; failed = true;
                problem = "The Spot's Bluetooth restarted when asked to scan, so the Bluetooth proxy is paused for six hours.";
                Log.w(HomeActivity.TAG, "ble: Bluetooth restarted after a scan started; pausing");
            }
            if (failed) {
                failed = false;
                if (scanning) quiet(context);
                scanning = false;
                tryAgainAt = now + 60_000;
            }
            if (scanning && (!wanted || now - startedAt > RESTART_EVERY_MS)) { quiet(context); scanning = false; }
            // Android refuses an app that starts scanning five times in 30 seconds: a failed start waits a minute.
            if (crashedAt > 0 && now - crashedAt < AFTER_CRASH_MS) wanted = false;
            if (wanted && !scanning && now >= tryAgainAt) {
                scanning = listen(context); startedAt = now; scanStartedAt = now;
                if (!scanning) tryAgainAt = now + 60_000;
            }
            try { Thread.sleep(scanning ? SEND_EVERY_MS : ASK_EVERY_MS); } catch (InterruptedException e) { break; }
        }
        if (scanning) quiet(context);
    }

    /** Starts scanning, or says why not (problem). */
    private static boolean listen(Context context) {
        if (context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            problem = "Axel needs the location permission to hear Bluetooth devices: Android's Settings, Apps, Axel, Permissions.";
            return false;
        }
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || !adapter.isEnabled()) { problem = "Bluetooth is off on the Spot: turn it on in quick settings."; return false; }
        android.location.LocationManager location = context.getSystemService(android.location.LocationManager.class);
        if (location != null && !location.isLocationEnabled()) { problem = "Android hears Bluetooth devices only with location on: turn on Location in quick settings."; return false; }
        ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_BALANCED)
            .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES).setReportDelay(0).build();
        List<ScanFilter> filters = Collections.singletonList(new ScanFilter.Builder().build());
        problem = "";
        androidScanner = adapter.getBluetoothLeScanner();
        if (androidScanner == null) { problem = "Android gave no Bluetooth LE scanner."; return false; }
        try {
            androidScanner.startScan(filters, settings, HEARD);
            Log.i(HomeActivity.TAG, "ble scan started");
            return true;
        } catch (RuntimeException e) {
            problem = "Android refused the Bluetooth scan: " + e.getMessage();
            Log.w(HomeActivity.TAG, "ble scan", e);
            return false;
        }
    }

    private static void quiet(Context context) {
        if (androidScanner != null) { try { androidScanner.stopScan(HEARD); } catch (RuntimeException ignored) { } }
        Log.i(HomeActivity.TAG, "ble scan stopped");
    }

    /** One advertisement as [address hex, rssi, address type, data base64]; its data without the zero padding. */
    private static void keep(ScanResult result) {
        try {
            ScanRecord record = result.getScanRecord();
            byte[] bytes = record == null ? null : record.getBytes();
            int end = 0;
            if (bytes != null) {
                while (end < bytes.length) { int length = bytes[end] & 0xff; if (length == 0) break; end += length + 1; }
                end = Math.min(Math.min(end, bytes.length), 62);
            }
            String data = end == 0 ? "" : Base64.encodeToString(bytes, 0, end, Base64.NO_WRAP);
            JSONArray item = new JSONArray().put(result.getDevice().getAddress().replace(":", "")).put(result.getRssi()).put(0).put(data);
            synchronized (waitingLock) { if (waiting.length() < MOST_WAITING) waiting.put(item); }
        } catch (RuntimeException ignored) { }
    }

    /** Whether Android offers Bluetooth LE scanning here (see above), and Bluetooth has not restarted on a scan lately. */
    private static boolean able(Context context) {
        return context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
            && !(crashedAt > 0 && System.currentTimeMillis() - crashedAt < AFTER_CRASH_MS);
    }

    /** Sends what was heard; true if a Home Assistant listens and the Spot should scan. */
    private static boolean ask(Context context, JSONArray ads, boolean scanning, boolean able) throws Exception {
        byte[] body = new JSONObject().put("ads", ads).put("scanning", scanning).put("able", able).put("connect", able && BleGatt.able(context)).put("problem", problem).toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + BrainService.PORT + "/api/bluetooth/heard").openConnection();
        try {
            c.setConnectTimeout(2_000); c.setReadTimeout(5_000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Host", "localhost:" + BrainService.PORT);
            c.setRequestProperty("Content-Type", "application/json");
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = c.getOutputStream()) { out.write(body); }
            if (c.getResponseCode() != 200) return false;
            ByteArrayOutputStream answer = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) { byte[] buf = new byte[1024]; int n; while ((n = in.read(buf)) > 0) answer.write(buf, 0, n); }
            return new JSONObject(answer.toString("UTF-8")).optBoolean("scan", false);
        } finally { c.disconnect(); }
    }
}
