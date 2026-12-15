package com.jaxels.spot;

import android.net.wifi.ScanResult;
import android.net.wifi.WifiManager;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * The first start after the web flasher (flasher/src/twrp.mjs): it may have left the Wi-Fi to join and a Gemini key in
 * /data/axel-setup/setup.json. They are used once, then the file is deleted whatever happened, so a password never
 * stays on the Spot outside Android's own Wi-Fi store. Nothing from the file is logged.
 */
final class FirstRun {
    static final File SETUP = new File("/data/axel-setup/setup.json");
    private static boolean started;

    static synchronized void start(HomeActivity home) {
        if (started || !SETUP.exists()) return;
        started = true;
        new Thread(() -> run(home), "jaxels-first-run").start();
    }

    private static void run(HomeActivity home) {
        JSONObject setup;
        try { setup = new JSONObject(new String(Files.readAllBytes(SETUP.toPath()), StandardCharsets.UTF_8)); }
        catch (Exception e) { Log.w(HomeActivity.TAG, "first run: unreadable setup file", e); forget(); return; }
        try {
            JSONObject wifi = setup.optJSONObject("wifi");
            if (wifi != null && !wifi.optString("ssid").isEmpty()) joinWifi(home, wifi.optString("ssid"), wifi.optString("password"));
            String key = setup.optString("key").trim();
            if (!key.isEmpty()) giveKey(key);
        } finally { forget(); }
    }

    /** Waits (up to a minute) for the network to show up in a scan, so its security is known, then joins it. */
    private static void joinWifi(HomeActivity home, String ssid, String password) {
        WifiManager manager = home.getApplicationContext().getSystemService(WifiManager.class);
        try { if (!manager.isWifiEnabled()) manager.setWifiEnabled(true); } catch (RuntimeException ignored) { }
        for (int i = 0; i < 12 && !heard(manager, ssid); i++) {
            try { manager.startScan(); } catch (RuntimeException ignored) { }
            sleep(5000);
        }
        String result = new WifiPicker(home).join(ssid, password);
        Log.i(HomeActivity.TAG, "first run: wifi " + (result.contains("\"ok\":true") ? "joined" : "not joined"));
    }

    private static boolean heard(WifiManager manager, String ssid) {
        try { for (ScanResult r : manager.getScanResults()) if (ssid.equals(r.SSID)) return true; } catch (RuntimeException ignored) { }
        return false;
    }

    /** The key goes to the brain as the settings page's Cloud choice would send it (POST /api/setup). */
    private static void giveKey(String key) {
        for (int i = 0; i < 90; i++) { // the brain takes a while on a first start
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(HomeActivity.PAGE + "api/setup").openConnection();
                c.setRequestMethod("POST"); c.setDoOutput(true); c.setConnectTimeout(1000); c.setReadTimeout(10_000);
                c.setRequestProperty("Content-Type", "application/json");
                byte[] body = new JSONObject().put("assistant", "cloud").put("service", "gemini").put("key", key).toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = c.getOutputStream()) { out.write(body); }
                int code = c.getResponseCode(); c.disconnect();
                Log.i(HomeActivity.TAG, "first run: key " + (code == 200 ? "saved" : "refused (" + code + ")"));
                return;
            } catch (Exception e) { sleep(2000); }
        }
        Log.w(HomeActivity.TAG, "first run: the brain did not answer; the key was not saved");
    }

    private static void forget() {
        if (SETUP.exists() && !SETUP.delete()) {
            // Not ours to delete: blank it at least.
            try { Files.write(SETUP.toPath(), new byte[0]); } catch (Exception ignored) { }
            Log.w(HomeActivity.TAG, "first run: could not delete the setup file");
        }
    }

    private static void sleep(long ms) { try { Thread.sleep(ms); } catch (InterruptedException ignored) { } }
}
