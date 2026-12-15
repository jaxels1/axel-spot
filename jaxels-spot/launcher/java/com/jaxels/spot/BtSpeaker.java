package com.jaxels.spot;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothProfile;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.browse.MediaBrowser;
import android.media.session.MediaController;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.lang.reflect.Method;

/**
 * The Spot as a Bluetooth speaker. The flash zip's overlay (installer/bluetooth-overlay) switches on the Bluetooth app's
 * A2DP sink, which plays what a phone sends by itself, and its AVRCP controller, whose media session gives the song and
 * play, pause and skip. This class makes the Spot discoverable when asked, accepts pairing while it is, and reports what
 * is connected and playing to the page ("bluetooth" events).
 */
final class BtSpeaker {
    private static final String SINK_STATE = "android.bluetooth.a2dp-sink.profile.action.CONNECTION_STATE_CHANGED";
    private static final String PLAYING_STATE = "android.bluetooth.a2dp-sink.profile.action.PLAYING_STATE_CHANGED";
    private static final ComponentName BROWSER = new ComponentName("com.android.bluetooth",
        "com.android.bluetooth.avrcpcontroller.BluetoothMediaBrowserService");
    private static final int SCAN_MODE_CONNECTABLE_DISCOVERABLE = 23;
    private static final int VARIANT_PASSKEY_CONFIRMATION = 2, VARIANT_CONSENT = 3;

    private final HomeActivity home;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
    private volatile long pairingUntil; // elapsedRealtime; 0 when not pairing
    private volatile String connected = ""; // name of the phone playing through the Spot, "" for none
    private volatile String connectedAddress = "";
    private MediaBrowser browser;
    private MediaController controller;
    private JSONObject lastPlaying = new JSONObject();
    private AudioFocusRequest duckFocus; // held while Axel listens or talks over the phone's music

    BtSpeaker(HomeActivity home) {
        this.home = home;
        if (adapter == null) return;
        IntentFilter filter = new IntentFilter();
        filter.addAction(BluetoothDevice.ACTION_PAIRING_REQUEST);
        filter.addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
        filter.addAction(SINK_STATE);
        filter.addAction(PLAYING_STATE);
        filter.addAction(BluetoothAdapter.ACTION_SCAN_MODE_CHANGED);
        filter.setPriority(IntentFilter.SYSTEM_HIGH_PRIORITY - 1); // before Settings' pairing dialog
        home.registerReceiver(events, filter);
        enableServices();
        main.post(this::connectBrowser);
    }

    // The Bluetooth app's manifest switches its A2DP sink and AVRCP controller services on or off from the same bools the
    // overlay sets, but Android reads a manifest without overlays. So with the overlay on, Bluetooth asks for services
    // that are off, fails to start and turns itself off (seen on the Spot, Dec 13). Switching them on here (stored by
    // Android, so once is enough) fixes that; Bluetooth is then turned back on if it gave up.
    private static final String[] SERVICES = { "a2dpsink.A2dpSinkService", "avrcpcontroller.AvrcpControllerService",
        "avrcpcontroller.BluetoothMediaBrowserService" };
    private void enableServices() {
        if (!available()) return;
        PackageManager pm = home.getPackageManager();
        boolean changed = false;
        for (String name : SERVICES) {
            ComponentName c = new ComponentName("com.android.bluetooth", "com.android.bluetooth." + name);
            try {
                if (pm.getComponentEnabledSetting(c) != PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                    pm.setComponentEnabledSetting(c, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
                    changed = true;
                }
            } catch (RuntimeException e) { Log.w(HomeActivity.TAG, "bluetooth: " + name + " " + e); return; }
        }
        if (changed) Log.i(HomeActivity.TAG, "bluetooth: speaker services switched on");
        // Bluetooth that failed at boot because of them is started again (only if it was meant to be on).
        if (changed && !adapter.isEnabled() && android.provider.Settings.Global.getInt(home.getContentResolver(), "bluetooth_on", 0) != 0)
            main.postDelayed(adapter::enable, 1500);
    }

    void close() {
        duck(false);
        try { home.unregisterReceiver(events); } catch (IllegalArgumentException ignored) { }
        if (browser != null) browser.disconnect();
    }

    /** Whether this LineageOS has the speaker side switched on (the overlay from the flash zip). */
    boolean available() {
        if (adapter == null) return false;
        try {
            Context bt = home.createPackageContext("com.android.bluetooth", 0);
            int id = bt.getResources().getIdentifier("profile_supported_a2dp_sink", "bool", "com.android.bluetooth");
            return id != 0 && bt.getResources().getBoolean(id);
        } catch (Exception e) { return false; }
    }

    /** Discoverable and accepting pairing for this many seconds (0 stops). Returns the state, as state() does. */
    String pair(int seconds) {
        if (adapter == null) return state();
        if (seconds <= 0) { pairingUntil = 0; setScanMode(BluetoothAdapter.SCAN_MODE_CONNECTABLE, 0); send("pairing", null); return state(); }
        if (!adapter.isEnabled()) adapter.enable();
        if ("Android".equals(adapter.getName())) adapter.setName("Axel");
        pairingUntil = SystemClock.elapsedRealtime() + seconds * 1000L;
        main.postDelayed(() -> { if (pairingUntil != 0 && SystemClock.elapsedRealtime() >= pairingUntil) { pairingUntil = 0; send("pairing", null); } }, seconds * 1000L + 200);
        Runnable discoverable = () -> {
            if (!setScanMode(SCAN_MODE_CONNECTABLE_DISCOVERABLE, seconds)) {
                // Without the hidden call, Android's own dialog asks on the screen.
                Intent ask = new Intent(BluetoothAdapter.ACTION_REQUEST_DISCOVERABLE)
                    .putExtra(BluetoothAdapter.EXTRA_DISCOVERABLE_DURATION, seconds).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try { home.startActivity(ask); } catch (RuntimeException e) { Log.w(HomeActivity.TAG, "bluetooth: discoverable " + e); }
            }
            send("pairing", null);
        };
        // Right after enable() the adapter needs a moment before it takes a scan mode.
        if (adapter.getState() == BluetoothAdapter.STATE_ON) discoverable.run(); else main.postDelayed(discoverable, 2500);
        return state();
    }

    /** play, pause, next or previous, for what the phone plays; duck and unduck while Axel listens or talks. */
    void control(String what) {
        main.post(() -> {
            if ("duck".equals(what) || "unduck".equals(what)) { duck("duck".equals(what)); return; }
            if (controller == null) return;
            MediaController.TransportControls t = controller.getTransportControls();
            switch (what) {
                case "play": t.play(); break;
                case "pause": t.pause(); break;
                case "next": t.skipToNext(); break;
                case "previous": t.skipToPrevious(); break;
                default: break;
            }
        });
    }

    // The Bluetooth app ducks the phone's sound to a quarter when another app takes transient focus that may duck
    // (A2dpSinkStreamHandler, AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK), and brings it back when that focus is let go.
    private void duck(boolean on) {
        AudioManager audio = home.getSystemService(AudioManager.class);
        if (audio == null) return;
        if (on && duckFocus == null) {
            duckFocus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()).build();
            audio.requestAudioFocus(duckFocus);
        } else if (!on && duckFocus != null) {
            audio.abandonAudioFocusRequest(duckFocus);
            duckFocus = null;
        }
    }

    /** Disconnects the phone that is connected (it stays paired). */
    void disconnect() {
        if (adapter == null || connectedAddress.isEmpty()) return;
        adapter.getProfileProxy(home, new BluetoothProfile.ServiceListener() {
            @Override public void onServiceConnected(int profile, BluetoothProfile proxy) {
                try {
                    BluetoothDevice device = adapter.getRemoteDevice(connectedAddress);
                    Method disconnect = proxy.getClass().getMethod("disconnect", BluetoothDevice.class);
                    disconnect.invoke(proxy, device);
                } catch (Exception e) { Log.w(HomeActivity.TAG, "bluetooth: disconnect " + e); }
                adapter.closeProfileProxy(profile, proxy);
            }
            @Override public void onServiceDisconnected(int profile) { }
        }, 11 /* BluetoothProfile.A2DP_SINK */);
    }

    /** { available, on, name, pairing (seconds left), connected, paired: [names], playing: {...} } */
    String state() {
        JSONObject out = new JSONObject();
        try {
            out.put("available", available());
            out.put("on", adapter != null && adapter.isEnabled());
            out.put("name", adapter == null ? "" : adapter.getName());
            long left = pairingUntil == 0 ? 0 : (pairingUntil - SystemClock.elapsedRealtime()) / 1000;
            out.put("pairing", Math.max(0, left));
            out.put("connected", connected);
            JSONArray paired = new JSONArray();
            if (adapter != null && adapter.isEnabled()) for (BluetoothDevice d : adapter.getBondedDevices()) paired.put(d.getName() == null ? "" : d.getName());
            out.put("paired", paired);
            out.put("playing", lastPlaying);
        } catch (JSONException | SecurityException ignored) { }
        return out.toString();
    }

    private final BroadcastReceiver events = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            String action = intent.getAction();
            BluetoothDevice device = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            String name = device == null || device.getName() == null ? "" : device.getName();
            if (BluetoothDevice.ACTION_PAIRING_REQUEST.equals(action)) {
                int variant = intent.getIntExtra(BluetoothDevice.EXTRA_PAIRING_VARIANT, -1);
                boolean pairing = pairingUntil != 0 && SystemClock.elapsedRealtime() < pairingUntil;
                // Accepted only while the Spot was asked to pair (like an Echo); otherwise Android's own dialog asks.
                if (pairing && device != null && (variant == VARIANT_PASSKEY_CONFIRMATION || variant == VARIANT_CONSENT)) {
                    try {
                        device.setPairingConfirmation(true);
                        if (isOrderedBroadcast()) abortBroadcast();
                        Log.i(HomeActivity.TAG, "bluetooth: pairing accepted");
                    } catch (SecurityException e) { Log.w(HomeActivity.TAG, "bluetooth: pairing " + e); }
                }
            } else if (BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(action)) {
                if (intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1) == BluetoothDevice.BOND_BONDED) {
                    pairingUntil = 0;
                    setScanMode(BluetoothAdapter.SCAN_MODE_CONNECTABLE, 0);
                    send("paired", name);
                }
            } else if (SINK_STATE.equals(action)) {
                int state = intent.getIntExtra(BluetoothProfile.EXTRA_STATE, -1);
                if (state == BluetoothProfile.STATE_CONNECTED) { connected = name; connectedAddress = device == null ? "" : device.getAddress(); send("connected", name); main.post(BtSpeaker.this::connectBrowser); }
                else if (state == BluetoothProfile.STATE_DISCONNECTED && device != null && device.getAddress().equals(connectedAddress)) {
                    connected = ""; connectedAddress = ""; lastPlaying = new JSONObject(); send("disconnected", name);
                }
            } else if (PLAYING_STATE.equals(action)) {
                send("playing", null);
            } else if (BluetoothAdapter.ACTION_SCAN_MODE_CHANGED.equals(action)) {
                if (intent.getIntExtra(BluetoothAdapter.EXTRA_SCAN_MODE, -1) != SCAN_MODE_CONNECTABLE_DISCOVERABLE && pairingUntil != 0) {
                    pairingUntil = 0; send("pairing", null);
                }
            }
        }
    };

    // BluetoothAdapter.setScanMode is hidden; the launcher is on the hidden API whitelist (sysconfig) and holds
    // BLUETOOTH_PRIVILEGED. Android 11 has (int, int); later ones (int, long).
    private boolean setScanMode(int mode, int seconds) {
        if (adapter == null) return false;
        try {
            Method m = BluetoothAdapter.class.getMethod("setScanMode", int.class, int.class);
            return (Boolean) m.invoke(adapter, mode, seconds);
        } catch (NoSuchMethodException e) {
            try {
                Method m = BluetoothAdapter.class.getMethod("setScanMode", int.class, long.class);
                return (Boolean) m.invoke(adapter, mode, seconds * 1000L);
            } catch (Exception e2) { Log.w(HomeActivity.TAG, "bluetooth: scan mode " + e2); return false; }
        } catch (Exception e) { Log.w(HomeActivity.TAG, "bluetooth: scan mode " + e); return false; }
    }

    // The AVRCP controller's media session: song details and transport controls for what the phone plays.
    private void connectBrowser() {
        if (browser != null && browser.isConnected()) return;
        if (browser != null) browser.disconnect();
        browser = new MediaBrowser(home, BROWSER, new MediaBrowser.ConnectionCallback() {
            @Override public void onConnected() {
                controller = new MediaController(home, browser.getSessionToken());
                controller.registerCallback(sessionEvents, main);
                report();
            }
            @Override public void onConnectionFailed() { controller = null; }
            @Override public void onConnectionSuspended() { controller = null; }
        }, null);
        try { browser.connect(); } catch (RuntimeException e) { Log.w(HomeActivity.TAG, "bluetooth: media " + e); }
    }

    private final MediaController.Callback sessionEvents = new MediaController.Callback() {
        @Override public void onMetadataChanged(MediaMetadata metadata) { report(); }
        @Override public void onPlaybackStateChanged(PlaybackState state) { report(); }
    };

    private void report() {
        if (controller == null) return;
        JSONObject now = new JSONObject();
        try {
            MediaMetadata m = controller.getMetadata();
            PlaybackState p = controller.getPlaybackState();
            if (m != null) {
                now.put("title", text(m.getString(MediaMetadata.METADATA_KEY_TITLE)));
                now.put("artist", text(m.getString(MediaMetadata.METADATA_KEY_ARTIST)));
                now.put("album", text(m.getString(MediaMetadata.METADATA_KEY_ALBUM)));
                now.put("duration", m.getLong(MediaMetadata.METADATA_KEY_DURATION));
            }
            now.put("playing", p != null && p.getState() == PlaybackState.STATE_PLAYING);
            now.put("position", p == null ? 0 : p.getPosition());
        } catch (JSONException ignored) { }
        if (now.toString().equals(lastPlaying.toString())) return;
        lastPlaying = now;
        send("playing", null);
    }

    private static String text(String s) { return s == null ? "" : s; }

    private void send(String event, String name) {
        try {
            JSONObject data = new JSONObject(state()).put("event", event);
            if (name != null) data.put("device", name);
            home.send("bluetooth", data);
        } catch (JSONException ignored) { }
    }

}
