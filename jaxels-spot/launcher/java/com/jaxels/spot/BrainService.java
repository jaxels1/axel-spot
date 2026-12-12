package com.jaxels.spot;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.IBinder;
import android.os.SystemClock;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Map;
import java.util.TimeZone;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Runs the jaxels brain on the Spot: the same Node.js server as the PC simulator, started from the Node runtime that
 * ships in the APK's native library folder (libjxnode.so). It listens on port 8080 on all interfaces; browsers on the
 * Wi-Fi only get in after pairing through the browser panel. If Node exits, it is restarted with a growing delay.
 */
public final class BrainService extends Service {
    static final int PORT = 8080;
    /** Where the flash zip puts the runtime. Used if Android will not run the copy from an updated app's own folder. */
    static final String SYSTEM_LIBS = "/system/priv-app/JaxelsSpot/lib/arm";
    private static Process node;
    private static android.net.wifi.WifiManager.MulticastLock multicast;
    private static Thread keeper;
    private static volatile boolean stopping;
    /** Node reads the time zone once, from TZ: a new zone in Android's settings restarts the brain to pick it up. */
    private final BroadcastReceiver zoneChanged = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { new Thread(BrainService::stopNode, "jaxels-zone").start(); }
    };
    /** Each time the Wi-Fi comes up, check the clock (the Spot forgets the date when unplugged; see Clock). */
    private final ConnectivityManager.NetworkCallback online = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { Clock.check(BrainService.this); }
    };

    /** A foreground service that may use the microphone: the wake word keeps working with the screen off (bedtime). */
    private void foreground() {
        Notification note = new Notification.Builder(this, "brain").setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("jaxels is running").setOngoing(true).build();
        try { startForeground(1, note, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); }
        catch (RuntimeException e) { startForeground(1, note); }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("brain", "jaxels", NotificationManager.IMPORTANCE_MIN));
        foreground();
        registerReceiver(zoneChanged, new IntentFilter(Intent.ACTION_TIMEZONE_CHANGED));
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(online);
        // Spotify Connect (lib/spotify.mjs) is found by phones over mDNS: Wi-Fi drops multicast without this lock.
        try {
            android.net.wifi.WifiManager wifi = getApplicationContext().getSystemService(android.net.wifi.WifiManager.class);
            if (multicast == null && wifi != null) { multicast = wifi.createMulticastLock("jaxels-spotify"); multicast.setReferenceCounted(false); multicast.acquire(); }
        } catch (RuntimeException e) { Log.w(HomeActivity.TAG, "no multicast lock", e); }
        // Again once the brain is up: it knows the home server's address, which the first check may have missed.
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> Clock.check(this), 75_000);
        // A version just installed by the updater is on trial (Updater.trial): it goes back if its brain never answers.
        Updater.trial(this);
        // Home Assistant's Bluetooth proxy: scans only while a Home Assistant listens (BleProxy.java).
        BleProxy.start(this);
        BleGatt.start(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        foreground(); // again each start: started while the launcher is in front, it may hear with the screen off
        synchronized (BrainService.class) {
            stopping = false;
            if (keeper == null || !keeper.isAlive()) { keeper = new Thread(this::keepRunning, "jaxels-brain"); keeper.start(); }
        }
        return START_STICKY;
    }

    private void keepRunning() {
        long delay = 1000;
        while (!stopping) {
            long started = SystemClock.elapsedRealtime();
            try {
                File brain = unpackBrain();
                stopNode();
                node = start(brain);
                Log.i(HomeActivity.TAG, "brain exited with " + node.waitFor());
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                Log.e(HomeActivity.TAG, "brain failed", e);
            }
            if (stopping) return;
            if (SystemClock.elapsedRealtime() - started > 60_000) delay = 1000;
            SystemClock.sleep(delay);
            delay = Math.min(delay * 2, 30_000);
        }
    }

    private Process start(File brain) throws IOException {
        File data = new File(getFilesDir(), "data"), log = new File(getFilesDir(), "brain.log");
        //noinspection ResultOfMethodCallIgnored
        data.mkdirs();
        if (log.length() > 1_000_000) { //noinspection ResultOfMethodCallIgnored
            log.renameTo(new File(getFilesDir(), "brain.old.log")); }
        IOException failure = null;
        for (String libs : new String[] { getApplicationInfo().nativeLibraryDir, SYSTEM_LIBS }) {
            if (!new File(libs, "libjxnode.so").exists()) continue;
            ProcessBuilder builder = new ProcessBuilder(libs + "/libjxnode.so", "--use-bundled-ca", new File(brain, "server.mjs").getPath());
            Map<String, String> env = builder.environment();
            env.put("HOME", getFilesDir().getPath());
            env.put("TMPDIR", getCacheDir().getPath());
            env.put("LD_LIBRARY_PATH", libs);
            env.put("JAXELS_DATA_DIR", data.getPath());
            env.put("JAXELS_HOST", "0.0.0.0");
            env.put("JAXELS_PORT", String.valueOf(PORT));
            env.put("JAXELS_DEVICE", "spot");
            env.put("TZ", TimeZone.getDefault().getID());
            env.put("JAXELS_VERSION", BuildInfo.VERSION_NAME);
            env.put("SSL_CERT_DIR", "/system/etc/security/cacerts");
            builder.directory(brain).redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(log));
            Log.i(HomeActivity.TAG, "starting brain " + BuildInfo.VERSION_NAME + " with " + libs);
            try { return builder.start(); }
            catch (IOException e) { failure = e; Log.w(HomeActivity.TAG, "cannot run Node from " + libs, e); }
        }
        throw failure != null ? failure : new IOException("the Node runtime is missing");
    }

    private static void stopNode() {
        Process old = node;
        if (old != null && old.isAlive()) { old.destroy(); SystemClock.sleep(600); if (old.isAlive()) old.destroyForcibly(); }
    }

    /**
     * Unpacks assets/brain.zip (server, page, shell) once per installed APK into files/brain/<versionCode>-<installed at>.
     * The install time is part of the name so an APK reinstalled with the same version code (a test build over USB)
     * does not keep running the brain files of the one before it.
     */
    private File unpackBrain() throws IOException {
        long installed = new File(getApplicationInfo().sourceDir).lastModified();
        File root = new File(getFilesDir(), "brain"), target = new File(root, BuildInfo.VERSION_CODE + "-" + installed);
        if (new File(target, ".complete").exists()) return target;
        File staging = new File(root, "staging");
        deleteTree(staging);
        try (ZipInputStream zip = new ZipInputStream(getAssets().open("brain.zip"))) {
            byte[] buffer = new byte[64 * 1024];
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
                File out = new File(staging, entry.getName());
                if (!out.getCanonicalPath().startsWith(staging.getCanonicalPath() + File.separator)) throw new IOException("bad entry " + entry.getName());
                if (entry.isDirectory()) { //noinspection ResultOfMethodCallIgnored
                    out.mkdirs(); continue; }
                //noinspection ResultOfMethodCallIgnored
                out.getParentFile().mkdirs();
                try (OutputStream stream = new FileOutputStream(out)) { for (int n; (n = zip.read(buffer)) > 0; ) stream.write(buffer, 0, n); }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        new File(staging, ".complete").createNewFile();
        File[] old = root.listFiles();
        if (old != null) for (File f : old) if (!f.equals(staging)) deleteTree(f);
        if (!staging.renameTo(target)) throw new IOException("could not move the brain into place");
        return target;
    }

    private static void deleteTree(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    @Override
    public void onDestroy() {
        stopping = true;
        unregisterReceiver(zoneChanged);
        try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(online); } catch (IllegalArgumentException ignored) {}
        BleProxy.stop();
        BleGatt.stop();
        stopNode();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
