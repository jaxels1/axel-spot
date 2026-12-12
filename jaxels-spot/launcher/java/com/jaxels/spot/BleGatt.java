package com.jaxels.spot;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Connections Home Assistant borrows through the Spot's Bluetooth proxy (lib/esphome.mjs). The brain lends up to three
 * at a time; this makes them with Android's GATT client. It asks the brain for commands with a long POST
 * /api/bluetooth/gatt (wait), and posts back what happened (events), each as soon as it happens.
 *
 * Android runs one GATT operation at a time on a connection, so each device has a queue, and an operation that hears
 * nothing in ten seconds is reported as failed so the next can go. Handles are the device's own ATT handles, which
 * Home Assistant keeps between connections: Android gives them for services and characteristics; a descriptor's is
 * read from its hidden instance id, or taken as the next handles after its characteristic, as GATT lays them out.
 * Pairing uses Android's own (a passkey shows Android's dialog on the screen).
 *
 * If Bluetooth restarts within a minute of a connection starting, connections stop for six hours (able says so to
 * the brain, which then no longer offers them), like the scan's guard in BleProxy.
 */
final class BleGatt {
    private static final long OP_TIMEOUT_MS = 10_000, CRASH_WINDOW_MS = 60_000, AFTER_CRASH_MS = 6 * 3_600_000L;
    private static final int MAX_LINKS = 3;
    private static Context app;
    private static HandlerThread looper;
    private static Handler handler;
    private static Thread asker, sender;
    private static volatile boolean stopping;
    private static volatile long connectStartedAt, crashedAt;
    private static final Object outLock = new Object();
    private static JSONArray out = new JSONArray();
    private static boolean resetSent;
    private static final Map<String, Link> links = new HashMap<>();
    private static BroadcastReceiver receiver;

    /** One device's connection: its GATT object, handles found, and the operations waiting their turn. */
    private static final class Link {
        final String address;
        BluetoothGatt gatt;
        boolean connected, discovering;
        int mtu = 23;
        final Map<Integer, BluetoothGattCharacteristic> characteristics = new HashMap<>();
        final Map<Integer, BluetoothGattDescriptor> descriptors = new HashMap<>();
        final Map<BluetoothGattDescriptor, Integer> descriptorHandles = new HashMap<>();
        final ArrayDeque<JSONObject> queue = new ArrayDeque<>();
        JSONObject running;
        Runnable timeout;
        String pairing; // "pair" or "unpair" while Android works on it
        Link(String address) { this.address = address; }
    }

    private BleGatt() { }

    /** Whether connections can be lent: Android has Bluetooth LE, and Bluetooth has not restarted on one lately. */
    static boolean able(Context context) {
        return context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
            && !(crashedAt > 0 && System.currentTimeMillis() - crashedAt < AFTER_CRASH_MS);
    }

    static synchronized void start(Context context) {
        if (asker != null && asker.isAlive()) return;
        app = context.getApplicationContext();
        if (!app.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) return;
        stopping = false;
        looper = new HandlerThread("jaxels-gatt");
        looper.start();
        handler = new Handler(looper.getLooper());
        synchronized (outLock) { out = new JSONArray(); resetSent = false; }
        receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent intent) { handler.post(() -> heard(intent)); }
        };
        IntentFilter filter = new IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
        filter.addAction(BluetoothAdapter.ACTION_STATE_CHANGED);
        app.registerReceiver(receiver, filter, null, handler);
        asker = new Thread(BleGatt::askLoop, "jaxels-gatt-ask");
        sender = new Thread(BleGatt::sendLoop, "jaxels-gatt-send");
        asker.setDaemon(true); sender.setDaemon(true);
        asker.start(); sender.start();
    }

    static synchronized void stop() {
        stopping = true;
        if (asker != null) asker.interrupt();
        if (sender != null) sender.interrupt();
        asker = sender = null;
        if (handler != null) handler.post(() -> { for (Link link : links.values()) close(link); links.clear(); });
        if (receiver != null) { try { app.unregisterReceiver(receiver); } catch (RuntimeException ignored) { } receiver = null; }
        if (looper != null) looper.quitSafely();
        looper = null;
    }

    // ----- Talking to the brain -----

    private static void askLoop() {
        while (!stopping) {
            try {
                JSONObject answer = post(new JSONObject().put("wait", true));
                JSONArray commands = answer.optJSONArray("commands");
                if (commands != null) for (int i = 0; i < commands.length(); i++) {
                    JSONObject command = commands.optJSONObject(i);
                    if (command != null) handler.post(() -> command(command));
                }
            } catch (Exception e) {
                // The brain is gone (restarting): it no longer knows the connections, so they are let go, and the
                // first message to the new one says so (reset).
                handler.post(() -> {
                    if (links.isEmpty()) return;
                    for (Link link : links.values()) close(link);
                    links.clear();
                    synchronized (outLock) { out = new JSONArray(); resetSent = false; outLock.notifyAll(); }
                });
                try { Thread.sleep(3_000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    private static void sendLoop() {
        while (!stopping) {
            JSONArray batch;
            boolean reset;
            synchronized (outLock) {
                while (out.length() == 0 && resetSent && !stopping) { try { outLock.wait(); } catch (InterruptedException e) { return; } }
                batch = out; out = new JSONArray(); reset = !resetSent;
            }
            try {
                JSONObject body = new JSONObject().put("events", batch);
                if (reset) body.put("reset", true);
                post(body);
                if (reset) synchronized (outLock) { resetSent = true; }
            } catch (Exception e) {
                // The brain is restarting: what happened is kept, and sent when it is back.
                synchronized (outLock) { for (int i = 0; i < batch.length() && out.length() < 400; i++) out.put(batch.opt(i)); }
                try { Thread.sleep(2_000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    private static void event(JSONObject event) {
        synchronized (outLock) { if (out.length() < 400) out.put(event); outLock.notifyAll(); }
    }

    private static JSONObject post(JSONObject message) throws Exception {
        byte[] body = message.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + BrainService.PORT + "/api/bluetooth/gatt").openConnection();
        try {
            c.setConnectTimeout(2_000); c.setReadTimeout(30_000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Host", "localhost:" + BrainService.PORT);
            c.setRequestProperty("Content-Type", "application/json");
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream o = c.getOutputStream()) { o.write(body); }
            if (c.getResponseCode() != 200) throw new IllegalStateException("brain answered " + c.getResponseCode());
            ByteArrayOutputStream answer = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) { byte[] buf = new byte[4096]; int n; while ((n = in.read(buf)) > 0) answer.write(buf, 0, n); }
            return new JSONObject(answer.toString("UTF-8"));
        } finally { c.disconnect(); }
    }

    // ----- Commands (on the handler thread) -----

    private static void command(JSONObject command) {
        String op = command.optString("op"), address = command.optString("address").toUpperCase();
        if (!BluetoothAdapter.checkBluetoothAddress(address)) return;
        Link link = links.get(address);
        try {
            switch (op) {
                case "connect": connect(address, link); return;
                case "disconnect":
                    if (link == null) { connection(address, false, 0); return; }
                    close(link); links.remove(address); connection(address, false, 0);
                    return;
                case "pair": pair(address, link); return;
                case "unpair": unpair(address, link); return;
                case "clearCache": {
                    boolean done = link == null || link.gatt == null || refresh(link.gatt);
                    event(new JSONObject().put("type", "clearCache").put("address", address).put("success", done).put("error", done ? 0 : 0x85));
                    return;
                }
                default:
                    if (link == null || !link.connected) { error(address, command.optInt("handle"), 0x85); return; }
                    link.queue.add(command);
                    next(link);
            }
        } catch (Exception e) {
            Log.w(HomeActivity.TAG, "gatt " + op, e);
            error(address, command.optInt("handle"), 0x85);
        }
    }

    private static void connect(String address, Link existing) throws Exception {
        if (existing != null) { if (existing.connected) connectedEvent(existing); return; }
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || !adapter.isEnabled() || !able(app) || links.size() >= MAX_LINKS) { connection(address, false, 0x80); return; }
        Link link = new Link(address);
        links.put(address, link);
        connectStartedAt = System.currentTimeMillis();
        BluetoothDevice device = adapter.getRemoteDevice(address);
        link.gatt = device.connectGatt(app, false, callback(link), BluetoothDevice.TRANSPORT_LE, BluetoothDevice.PHY_LE_1M_MASK, handler);
        if (link.gatt == null) { links.remove(address); connection(address, false, 0x85); }
        else Log.i(HomeActivity.TAG, "gatt: connecting for Home Assistant");
    }

    private static void pair(String address, Link link) throws Exception {
        BluetoothDevice device = BluetoothAdapter.getDefaultAdapter().getRemoteDevice(address);
        if (device.getBondState() == BluetoothDevice.BOND_BONDED) { pairEvent(address, true, 0); return; }
        if (link == null || !link.connected) { pairEvent(address, false, 0x85); return; }
        link.pairing = "pair";
        if (!device.createBond()) { link.pairing = null; pairEvent(address, false, 0x85); }
    }

    private static void unpair(String address, Link link) throws Exception {
        BluetoothDevice device = BluetoothAdapter.getDefaultAdapter().getRemoteDevice(address);
        if (device.getBondState() == BluetoothDevice.BOND_NONE) { unpairEvent(address, true, 0); return; }
        boolean asked;
        try { asked = (Boolean) BluetoothDevice.class.getMethod("removeBond").invoke(device); }
        catch (ReflectiveOperationException | RuntimeException e) { asked = false; }
        if (!asked) { unpairEvent(address, false, 0x85); return; }
        if (link != null) link.pairing = "unpair";
        else handler.postDelayed(() -> { try { unpairEvent(address, device.getBondState() == BluetoothDevice.BOND_NONE, 0); } catch (Exception ignored) { } }, 3_000);
    }

    /** The next waiting operation of a connection, if none runs. */
    private static void next(Link link) {
        while (link.running == null && !link.queue.isEmpty()) {
            JSONObject op = link.queue.poll();
            int handle = op.optInt("handle");
            boolean started = false;
            try {
                switch (op.optString("op")) {
                    case "read": {
                        BluetoothGattCharacteristic ch = link.characteristics.get(handle);
                        started = ch != null && link.gatt.readCharacteristic(ch);
                        break;
                    }
                    case "write": {
                        BluetoothGattCharacteristic ch = link.characteristics.get(handle);
                        if (ch == null) break;
                        ch.setWriteType(op.optBoolean("response") ? BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT : BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE);
                        ch.setValue(Base64.decode(op.optString("data"), Base64.DEFAULT));
                        started = link.gatt.writeCharacteristic(ch);
                        break;
                    }
                    case "readDescriptor": {
                        BluetoothGattDescriptor d = link.descriptors.get(handle);
                        started = d != null && link.gatt.readDescriptor(d);
                        break;
                    }
                    case "writeDescriptor": {
                        BluetoothGattDescriptor d = link.descriptors.get(handle);
                        if (d == null) break;
                        d.setValue(Base64.decode(op.optString("data"), Base64.DEFAULT));
                        started = link.gatt.writeDescriptor(d);
                        break;
                    }
                    case "notify": {
                        // Only Android's side: Home Assistant writes the device's CCCD itself (REMOTE_CACHING).
                        BluetoothGattCharacteristic ch = link.characteristics.get(handle);
                        if (ch != null && link.gatt.setCharacteristicNotification(ch, op.optBoolean("enable"))) {
                            event(new JSONObject().put("type", "notifyDone").put("address", link.address).put("handle", handle));
                        } else error(link.address, handle, 0x01);
                        continue;
                    }
                    default: continue;
                }
            } catch (Exception e) { started = false; }
            if (!started) { error(link.address, handle, link.characteristics.containsKey(handle) || link.descriptors.containsKey(handle) ? 0x85 : 0x01); continue; }
            link.running = op;
            link.timeout = () -> { if (link.running == op) { link.running = null; error(link.address, handle, 0x85); next(link); } };
            handler.postDelayed(link.timeout, OP_TIMEOUT_MS);
        }
    }

    /** The running operation finished: reported by the caller; the next one starts. */
    private static void finished(Link link) {
        if (link.timeout != null) handler.removeCallbacks(link.timeout);
        link.running = null; link.timeout = null;
        next(link);
    }

    // ----- Android's callbacks (on the handler thread, given to connectGatt) -----

    private static BluetoothGattCallback callback(Link link) {
        return new BluetoothGattCallback() {
            @Override public void onConnectionStateChange(BluetoothGatt gatt, int status, int state) {
                if (links.get(link.address) != link) { gatt.close(); return; }
                if (state == BluetoothProfile.STATE_CONNECTED) {
                    link.discovering = true;
                    if (!gatt.requestMtu(517) && !gatt.discoverServices()) drop(link, 0x85);
                } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                    drop(link, status == BluetoothGatt.GATT_SUCCESS ? 0 : status);
                }
            }
            @Override public void onMtuChanged(BluetoothGatt gatt, int mtu, int status) {
                if (status == BluetoothGatt.GATT_SUCCESS) link.mtu = mtu;
                if (link.discovering && !link.connected && !gatt.discoverServices()) drop(link, 0x85);
            }
            @Override public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (links.get(link.address) != link || link.connected) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { drop(link, status); return; }
                link.discovering = false; link.connected = true;
                connectedEvent(link);
            }
            @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic ch, int status) {
                reply(link, "read", ch.getInstanceId(), status, ch.getValue());
            }
            @Override public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic ch, int status) {
                if (link.running == null) return;
                boolean answer = link.running.optBoolean("response") || !"write".equals(link.running.optString("op"));
                if (answer || status != BluetoothGatt.GATT_SUCCESS) reply(link, "write", ch.getInstanceId(), status, null);
                else finished(link);
            }
            @Override public void onDescriptorRead(BluetoothGatt gatt, BluetoothGattDescriptor d, int status) {
                reply(link, "read", handleOf(link, d), status, d.getValue());
            }
            @Override public void onDescriptorWrite(BluetoothGatt gatt, BluetoothGattDescriptor d, int status) {
                reply(link, "write", handleOf(link, d), status, null);
            }
            @Override public void onCharacteristicChanged(BluetoothGatt gatt, BluetoothGattCharacteristic ch) {
                try {
                    byte[] value = ch.getValue();
                    event(new JSONObject().put("type", "notify").put("address", link.address).put("handle", ch.getInstanceId())
                        .put("data", value == null ? "" : Base64.encodeToString(value, Base64.NO_WRAP)));
                } catch (Exception ignored) { }
            }
        };
    }

    private static void reply(Link link, String type, int handle, int status, byte[] value) {
        if (link.running == null) return; // an answer after its operation timed out: already reported
        try {
            if (status != BluetoothGatt.GATT_SUCCESS) error(link.address, handle, status);
            else {
                JSONObject e = new JSONObject().put("type", type).put("address", link.address).put("handle", handle);
                if (value != null) e.put("data", Base64.encodeToString(value, Base64.NO_WRAP));
                event(e);
            }
        } catch (Exception ignored) { }
        finished(link);
    }

    /** Bond changes (pairing) and Bluetooth turning off. */
    private static void heard(Intent intent) {
        try {
            if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(intent.getAction())) {
                int state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.STATE_OFF);
                if (state == BluetoothAdapter.STATE_ON) return;
                if (connectStartedAt > 0 && System.currentTimeMillis() - connectStartedAt < CRASH_WINDOW_MS && !links.isEmpty()) {
                    crashedAt = System.currentTimeMillis();
                    Log.w(HomeActivity.TAG, "gatt: Bluetooth restarted soon after a connection started; pausing connections");
                }
                for (Link link : links.values().toArray(new Link[0])) drop(link, 0x85);
                return;
            }
            BluetoothDevice device = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            if (device == null) return;
            int state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.BOND_NONE);
            int before = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, BluetoothDevice.BOND_NONE);
            Link link = links.get(device.getAddress());
            if (link == null || link.pairing == null) return;
            if ("pair".equals(link.pairing) && state == BluetoothDevice.BOND_BONDED) { link.pairing = null; pairEvent(link.address, true, 0); }
            else if ("pair".equals(link.pairing) && state == BluetoothDevice.BOND_NONE && before == BluetoothDevice.BOND_BONDING) { link.pairing = null; pairEvent(link.address, false, 0x05); }
            else if ("unpair".equals(link.pairing) && state == BluetoothDevice.BOND_NONE) { link.pairing = null; unpairEvent(link.address, true, 0); }
        } catch (Exception e) { Log.w(HomeActivity.TAG, "gatt bond", e); }
    }

    // ----- Connections -----

    private static void drop(Link link, int error) {
        if (links.get(link.address) != link) return;
        links.remove(link.address);
        close(link);
        connection(link.address, false, error);
    }

    private static void close(Link link) {
        if (link.timeout != null) handler.removeCallbacks(link.timeout);
        link.running = null; link.queue.clear(); link.connected = false;
        if (link.gatt != null) { try { link.gatt.disconnect(); link.gatt.close(); } catch (RuntimeException ignored) { } link.gatt = null; }
    }

    private static void connection(String address, boolean connected, int error) {
        try { event(new JSONObject().put("type", "connection").put("address", address).put("connected", connected).put("error", error)); }
        catch (Exception ignored) { }
    }

    /** Connected, with the device's services as Home Assistant wants them: handles, UUIDs and properties. */
    private static void connectedEvent(Link link) {
        try {
            link.characteristics.clear(); link.descriptors.clear(); link.descriptorHandles.clear();
            JSONArray services = new JSONArray();
            for (BluetoothGattService service : link.gatt.getServices()) {
                JSONArray chars = new JSONArray();
                for (BluetoothGattCharacteristic ch : service.getCharacteristics()) {
                    int handle = ch.getInstanceId();
                    link.characteristics.put(handle, ch);
                    JSONArray descriptors = new JSONArray();
                    List<BluetoothGattDescriptor> list = ch.getDescriptors();
                    for (int i = 0; i < list.size(); i++) {
                        BluetoothGattDescriptor d = list.get(i);
                        int dh = descriptorHandle(d, handle + 1 + i);
                        link.descriptors.put(dh, d); link.descriptorHandles.put(d, dh);
                        descriptors.put(new JSONObject().put("uuid", d.getUuid().toString()).put("handle", dh));
                    }
                    chars.put(new JSONObject().put("uuid", ch.getUuid().toString()).put("handle", handle).put("properties", ch.getProperties()).put("descriptors", descriptors));
                }
                services.put(new JSONObject().put("uuid", service.getUuid().toString()).put("handle", service.getInstanceId()).put("characteristics", chars));
            }
            event(new JSONObject().put("type", "connection").put("address", link.address).put("connected", true).put("mtu", link.mtu).put("services", services));
            Log.i(HomeActivity.TAG, "gatt: connected for Home Assistant, " + services.length() + " services");
        } catch (Exception e) { Log.w(HomeActivity.TAG, "gatt services", e); drop(link, 0x85); }
    }

    private static Method descriptorInstance;
    private static boolean descriptorInstanceTried;

    /** A descriptor's ATT handle: Android's hidden instance id where it can be read, else the GATT layout's guess. */
    private static int descriptorHandle(BluetoothGattDescriptor d, int guess) {
        if (!descriptorInstanceTried) {
            descriptorInstanceTried = true;
            try { descriptorInstance = BluetoothGattDescriptor.class.getMethod("getInstanceId"); }
            catch (ReflectiveOperationException | RuntimeException e) { Log.i(HomeActivity.TAG, "gatt: descriptor handles are guessed"); }
        }
        if (descriptorInstance != null) {
            try { int h = (Integer) descriptorInstance.invoke(d); if (h > 0) return h; } catch (ReflectiveOperationException | RuntimeException ignored) { }
        }
        return guess;
    }

    private static int handleOf(Link link, BluetoothGattDescriptor d) {
        Integer h = link.descriptorHandles.get(d);
        return h == null ? 0 : h;
    }

    private static boolean refresh(BluetoothGatt gatt) {
        try { return (Boolean) BluetoothGatt.class.getMethod("refresh").invoke(gatt); }
        catch (ReflectiveOperationException | RuntimeException e) { return false; }
    }

    private static void error(String address, int handle, int error) {
        try { event(new JSONObject().put("type", "error").put("address", address).put("handle", handle).put("error", error)); }
        catch (Exception ignored) { }
    }

    private static void pairEvent(String address, boolean paired, int error) {
        try { event(new JSONObject().put("type", "pair").put("address", address).put("paired", paired).put("error", error)); }
        catch (Exception ignored) { }
    }

    private static void unpairEvent(String address, boolean success, int error) {
        try { event(new JSONObject().put("type", "unpair").put("address", address).put("success", success).put("error", error)); }
        catch (Exception ignored) { }
    }
}
