package com.jaxels.spot;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.file.Files;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Random;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

/**
 * The wake word ("hey computer", or also plain "computer" when the setting allows it), heard on the Spot itself with openWakeWord: small models made only to
 * spot one word, run offline. No sound leaves the Spot and nothing it hears is kept.
 * The page asks for it while jaxels may be woken (listen(true)) and stops it (listen(false)) while it records, speaks or
 * is muted, so only one of them holds the microphone. When the word is heard, the microphone is let go at once and the
 * page gets a "wake" event; it plays a short chime and starts listening, as a tap on the eyes does.
 */
final class WakeWord {
    static final int RATE = 16000;
    /** The word's models, in assets/wake/ with openWakeWord's two shared models: HEY_MODEL hears only "hey computer"
     * (trained for jaxels, Dec 6 2026), ANY_MODEL also plain "computer". The page picks one (needsHey). */
    static final String HEY_MODEL = "hey_computer.onnx", ANY_MODEL = "computer_v2.onnx";
    /** How sure the model must be (0 to 1): openWakeWord's usual 0.5, and higher while music plays, whose singing can
     * sound like the word. Not measured on the Spot: chosen Dec 6 2026 after too many wakes from music and talk. */
    static final float THRESHOLD = .5f, MUSIC_THRESHOLD = .7f;
    /** How many 80 ms steps in a row must reach it. Was 2; the user asked for 1 (Dec 6 2026) after the Spot logged
     * single steps of .64, .70 and .99 that did not wake it. On the test clips, 1 also wakes "wake-after-talk" (one step
     * at .995, missed with 2) and "the computer is…" (it says the word); the clips without the word stay at 0. */
    static final int IN_A_ROW = 1;
    /** The same for HEY_MODEL, which is more sure of what it hears but holds its score briefly: measured Dec 6 2026 on
     * the Spot, a clip it hears reaches .9 for 2 steps only, and "computer" alone or "the computer is on my desk" never
     * pass .025, so one step is enough. The user found .5 too deaf; live tries of theirs that missed with music playing
     * scored .068, .159, .201 and .265 (logged near misses, Dec 6 2026), so the bar is .12, and .15 while music plays. */
    static final float HEY_THRESHOLD = .12f, HEY_MUSIC_THRESHOLD = .15f;
    static final int HEY_IN_A_ROW = 1;
    /** The sound around a wake (2 s before it and 160 ms after) goes with the "wake" event: the brain has the home
     * server's Whisper check that the word was really said (server.mjs, /api/wake-check), and the page stops listening
     * if not. Added Dec 7 2026 after random wakes overnight while the user scrolled on their phone. */
    static final int CLIP_CHUNKS = 25, AFTER_CHUNKS = 2;

    private final HomeActivity home;
    private final Object lock = new Object();
    private boolean wanted, closed;
    private Thread worker;
    private Detector detector;
    private String detectorWords;
    private volatile boolean hey;
    /** The wake words chosen in settings (Voice): up to two of WORDS at once, as model file names joined by commas, each
     * heard by its own model on the same shared speech features. Empty: the "hey computer" setting picks one. */
    private volatile String words = "";
    /** The words that come with jaxels (assets/wake/). hey_computer and hey_axel were trained for it; the others are from the
     * Home Assistant wake words community collection (MIT; alexa is Apache 2.0). */
    static final String[] WORDS = { "hey_computer.onnx", "computer_v2.onnx", "alexa.onnx", "jarvis.onnx", "hey_nabu.onnx",
        "ok_nabu.onnx", "ok_computer.onnx", "hey_friday.onnx", "hey_house.onnx", "wheatley.onnx", "glados.onnx", "marvin.onnx",
        "hey_axel.onnx" };
    void words(String list) {
        StringBuilder chosen = new StringBuilder();
        int count = 0;
        for (String name : String.valueOf(list).split(",")) {
            name = name.trim();
            if (!java.util.Arrays.asList(WORDS).contains(name) || chosen.indexOf(name) >= 0 || count == 2) continue;
            if (chosen.length() > 0) chosen.append(',');
            chosen.append(name); count++;
        }
        words = chosen.toString();
    }
    private String wordsNow() { String chosen = words; return chosen.isEmpty() ? (hey ? HEY_MODEL : ANY_MODEL) : chosen; }

    WakeWord(HomeActivity home) { this.home = home; }

    /** Listens from now on, or stops listening and lets the microphone go. */
    void listen(boolean on) {
        synchronized (lock) {
            if (closed || on == wanted) return;
            wanted = on;
            lock.notifyAll();
            if (on && worker == null) {
                worker = new Thread(this::run, "jaxels-wake");
                worker.setPriority(Thread.NORM_PRIORITY - 1);
                worker.start();
            }
        }
    }

    private volatile boolean strict;
    /** Echo cancellation on the microphone (settings, wake word): on unless turned off. echoState is what it last was. */
    private volatile boolean echoWanted = true;
    private volatile String echoState = "";
    void echo(boolean on) { echoWanted = on; }
    String echoState() { return echoState; }

    /** The baby monitor (settings, Baby monitor): while a paired phone listens, what the microphone hears goes to the
     * page in 200 ms pieces (HomeActivity.monitorSound), and from there only to that phone; nothing is kept. detect is
     * false when the wake word is off and only the monitor holds the microphone. */
    private volatile boolean monitor, detect = true;
    void monitor(boolean on) { monitor = on; }
    void detect(boolean on) { detect = on; }

    /** True while music plays: a higher score is needed (MUSIC_THRESHOLD). */
    void strict(boolean on) { strict = on; }

    /** "Stop" with no wake word (StopWord, assets/wake/stop.jxw): the page turns it on while an alarm or timer rings,
     * with the wake word itself not listened for then. Heard: a "stop-word" event to the page. */
    private volatile boolean stopOn;
    private StopWord stopWord;
    void stopWord(boolean on) { stopOn = on; }

    /** The wake word sensitivity in settings (Voice): low needs a surer score and one more step in a row, high a little
     * less sure. normal is the tuning above. */
    private volatile float scale = 1f;
    private volatile int extraSteps = 0;
    void sensitivity(String level) {
        scale = "low".equals(level) ? 1.4f : "high".equals(level) ? .75f : 1f;
        extraSteps = "low".equals(level) ? 1 : 0;
    }

    /** After wakes that turned out to be false (no one spoke, or the home server's Whisper did not hear the word), the
     * page asks for a surer score for a while: false wakes come in runs (a TV, a phone video), real ones do not. */
    private volatile long backoffUntil;
    void backoff(int seconds) { backoffUntil = System.currentTimeMillis() + Math.max(0, Math.min(3600, seconds)) * 1000L; }

    private float bar(float base) {
        float bar = base * scale * (System.currentTimeMillis() < backoffUntil ? 1.3f : 1f);
        return Math.min(.95f, bar);
    }

    /** True: only "hey computer" wakes it (HEY_MODEL); false: plain "computer" does too (ANY_MODEL). While it listens,
     * the change ends the current listening and the next one loads the other model. */
    void needsHey(boolean on) { hey = on; }

    void close() {
        synchronized (lock) { closed = true; wanted = false; lock.notifyAll(); }
    }

    private boolean wanted() { synchronized (lock) { return wanted; } }

    private void run() {
        try {
            while (true) {
                synchronized (lock) {
                    while (!wanted && !closed) lock.wait();
                    if (closed) return;
                }
                session();
            }
        } catch (InterruptedException ignored) {
        } catch (Throwable e) {
            Log.e(HomeActivity.TAG, "wake word", e);
            state("error", String.valueOf(e.getMessage()));
        } finally {
            synchronized (lock) { worker = null; wanted = false; }
        }
    }

    /** Listens until the word is heard or the page asks it to stop. */
    private void session() throws IOException, OrtException {
        if (home.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            throw new IOException("no microphone permission");
        }
        String want = wordsNow();
        String[] names = want.split(",");
        if (detector == null || !want.equals(detectorWords)) {
            state("loading", null);
            if (detector != null) { detector.close(); detector = null; }
            byte[][] models = new byte[names.length][];
            for (int i = 0; i < names.length; i++) models[i] = asset(home, "wake/" + names[i]);
            detector = new Detector(asset(home, "wake/melspectrogram.onnx"), asset(home, "wake/embedding_model.onnx"), models);
            detectorWords = want;
            Log.i(HomeActivity.TAG, "wake words: " + want);
        }
        detector.reset();
        if (stopWord == null) {
            try { stopWord = new StopWord(asset(home, "wake/stop.jxw")); }
            catch (IOException | RuntimeException e) { Log.w(HomeActivity.TAG, "stop word: " + e); }
        }
        boolean stopping = false;
        int size = Math.max(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), Detector.CHUNK * 4);
        AudioRecord mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT, size);
        boolean woke = false;
        float wokeScore = 0;
        String heardWordName = null;
        int heardIndex = -1;
        String clip = null;
        // Echo cancellation: Android's own echo canceller (the Spot's audio effects list "aec", from AOSP's audio
        // pre-processing) on the wake word's microphone, so jaxels' own music and voice are taken out of what it hears.
        // Logged once: whether it exists and switched on.
        android.media.audiofx.AcousticEchoCanceler echo = null;
        if (echoWanted && android.media.audiofx.AcousticEchoCanceler.isAvailable()) {
            try {
                echo = android.media.audiofx.AcousticEchoCanceler.create(mic.getAudioSessionId());
                if (echo != null) echo.setEnabled(true);
            } catch (RuntimeException e) { echo = null; }
        }
        String echoNow = echo == null ? (echoWanted ? "not available" : "off") : echo.getEnabled() ? "on" : "would not switch on";
        if (!echoNow.equals(echoState)) { echoState = echoNow; Log.i(HomeActivity.TAG, "wake word: echo cancellation " + echoNow); }
        short[][] ring = new short[CLIP_CHUNKS + AFTER_CHUNKS][Detector.CHUNK];
        int filled = 0, after = -1;
        try {
            if (mic.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("the microphone did not open");
            mic.startRecording();
            state("listening", null);
            short[] chunk = new short[Detector.CHUNK];
            int[] sure = new int[names.length];
            int heardWord = -1;
            int silentChunks = 0;
            float near = 0; // the highest score of a near miss, for tuning (logged as a number only)
            while (wanted() && want.equals(wordsNow())) {
                int read = 0;
                while (read < chunk.length && wanted()) {
                    int n = mic.read(chunk, read, chunk.length - read);
                    if (n < 0) throw new IOException("the microphone stopped (" + n + ")");
                    read += n;
                }
                if (read < chunk.length) continue;
                // With the screen fully off at bedtime, Android may hand an app's microphone only silence (exact zeros,
                // never real sound). After 3 s of that the screen comes back as a black screen at its lowest level, which
                // keeps the microphone working. Only whether every sample is zero is looked at; nothing is kept.
                if (home.screenIsOff()) {
                    boolean zero = true;
                    for (short sample : chunk) if (sample != 0) { zero = false; break; }
                    silentChunks = zero ? silentChunks + 1 : 0;
                    if (silentChunks >= 38) { silentChunks = 0; home.screenOffFailed(); }
                } else silentChunks = 0;
                System.arraycopy(ring, 1, ring, 0, ring.length - 1);  // 27 references: no copying of sound
                ring[ring.length - 1] = chunk.clone();
                filled = Math.min(ring.length, filled + 1);
                if (monitor) home.monitorSound(chunk);
                if (stopOn && stopWord != null) {
                    if (!stopping) { stopWord.reset(); stopping = true; }
                    if (stopWord.feed(chunk, chunk.length)) {
                        Log.i(HomeActivity.TAG, "stop word heard");
                        home.send("stop-word", new JSONObject());
                    }
                } else stopping = false;
                if (!detect) continue;
                if (after >= 0) { if (++after >= AFTER_CHUNKS) { woke = true; break; } continue; }
                float[] scores = detector.feed(chunk);
                float best = 0, bestBar = 1;
                for (int w = 0; w < names.length && heardWord < 0; w++) {
                    boolean heyModel = names[w].equals(HEY_MODEL);
                    float bar = bar(heyModel ? (strict ? HEY_MUSIC_THRESHOLD : HEY_THRESHOLD) : (strict ? MUSIC_THRESHOLD : THRESHOLD));
                    sure[w] = scores[w] >= bar ? sure[w] + 1 : 0;
                    if (sure[w] >= (heyModel ? HEY_IN_A_ROW : IN_A_ROW) + extraSteps) { heardWord = w; wokeScore = scores[w]; }
                    if (scores[w] / bar > best / bestBar) { best = scores[w]; bestBar = bar; }
                }
                if (heardWord >= 0) {
                    after = 0; heardIndex = heardWord; heardWordName = names[heardWord].replace(".onnx", "");
                    if (AFTER_CHUNKS == 0) { woke = true; break; }
                    continue;
                }
                if (best >= .05f) near = Math.max(near, best);
                else if (near > 0) {
                    Log.i(HomeActivity.TAG, String.format(Locale.ROOT, "wake word: near miss, score %.3f (needs %.2f)", near, bestBar));
                    near = 0;
                }
            }
        } finally {
            try { mic.stop(); } catch (IllegalStateException ignored) { }
            if (echo != null) echo.release();
            mic.release();
            if (woke) clip = clipOf(ring, filled);
        }
        if (woke) {
            synchronized (lock) { wanted = false; }
            Log.i(HomeActivity.TAG, String.format(Locale.ROOT, "wake word heard, score %.3f", wokeScore));
            JSONObject wake = new JSONObject();
            try {
                wake.put("score", (double) wokeScore);
                if (heardWordName != null) { wake.put("word", heardWordName); wake.put("index", heardIndex); }
                if (clip != null) wake.put("clip", clip);
            } catch (JSONException ignored) { }
            home.wake(); // a dark bedtime screen lights up for the answer
            home.send("wake", wake);
        }
        state(wanted() ? "listening" : "off", null);
    }

    /** The last filled chunks, oldest first, as 16 kHz 16-bit little-endian PCM in base64. */
    private static String clipOf(short[][] ring, int filled) {
        ByteBuffer bytes = ByteBuffer.allocate(filled * Detector.CHUNK * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = ring.length - filled; i < ring.length; i++) for (short sample : ring[i]) bytes.putShort(sample);
        return Base64.encodeToString(bytes.array(), Base64.NO_WRAP);
    }

    private void state(String state, String problem) {
        try {
            JSONObject data = new JSONObject().put("state", state);
            if (problem != null) data.put("problem", problem);
            home.send("wake-state", data);
        } catch (JSONException ignored) { }
    }

    private static byte[] asset(Context context, String name) throws IOException {
        try (InputStream in = context.getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
            return out.toByteArray();
        }
    }

    /**
     * openWakeWord's streaming detection, as in its Python package (openwakeword/utils.py, AudioFeatures, and
     * model.py): every 80 ms of sound becomes mel spectrogram frames (with 30 ms of the sound before it), the last 76
     * frames become one 96-number speech feature, and the word's model scores the last 16 features (1.28 s).
     */
    static final class Detector implements AutoCloseable {
        static final int CHUNK = 1280;                       // 80 ms at 16 kHz
        private static final int CONTEXT = 160 * 3;
        private static final int MEL_BINS = 32, MEL_WINDOW = 76, MEL_STEP = 8, FEATURE = 96, FEATURE_KEEP = 120;
        private final OrtEnvironment env = OrtEnvironment.getEnvironment();
        private final OrtSession mel, embedding;
        private final OrtSession[] words;
        private final String[] wordInputs;
        private final int[] wordFrames;
        private final List<float[]> startFeatures = new ArrayList<>();
        private final ArrayDeque<float[]> mels = new ArrayDeque<>(), features = new ArrayDeque<>();
        private short[] recent = new short[0];
        private int scored;

        Detector(byte[] melModel, byte[] embeddingModel, byte[]... wordModels) throws OrtException {
            OrtSession.SessionOptions options = new OrtSession.SessionOptions();
            options.setIntraOpNumThreads(1);
            options.setInterOpNumThreads(1);
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            String engine = System.getProperty("wake.engine", "xnnpack"); // about twice as fast on the Spot (measured)
            if (engine.equals("xnnpack")) options.addXnnpack(Collections.singletonMap("intra_op_num_threads", "1"));
            if (engine.equals("nnapi")) options.addNnapi();
            mel = env.createSession(melModel, options);
            embedding = env.createSession(embeddingModel, options);
            words = new OrtSession[wordModels.length]; wordInputs = new String[wordModels.length]; wordFrames = new int[wordModels.length];
            for (int i = 0; i < wordModels.length; i++) {
                words[i] = env.createSession(wordModels[i], options);
                wordInputs[i] = words[i].getInputNames().iterator().next();
                long[] shape = ((ai.onnxruntime.TensorInfo) words[i].getInputInfo().get(wordInputs[i]).getInfo()).getShape();
                wordFrames[i] = (int) shape[1];
            }
            // Like openWakeWord, the features start out as those of 4 s of faint noise.
            Random random = new Random(1);
            short[] noise = new short[RATE * 4];
            for (int i = 0; i < noise.length; i++) noise[i] = (short) (random.nextInt(2000) - 1000);
            List<float[]> spectrogram = melspectrogram(noise);
            for (int i = 0; i + MEL_WINDOW <= spectrogram.size(); i += MEL_STEP) startFeatures.add(embed(spectrogram.subList(i, i + MEL_WINDOW)));
            reset();
        }

        /** Forgets what it heard, as at the start. */
        void reset() {
            mels.clear();
            for (int i = 0; i < MEL_WINDOW; i++) { float[] ones = new float[MEL_BINS]; java.util.Arrays.fill(ones, 1f); mels.add(ones); }
            features.clear();
            features.addAll(startFeatures);
            while (features.size() > FEATURE_KEEP) features.removeFirst();
            recent = new short[0];
            scored = 0;
        }

        /** Takes the next 80 ms of sound (CHUNK samples); each word's score, 0 to 1 (0 for the first 5, as it settles). */
        float[] feed(short[] chunk) throws OrtException {
            short[] sound = new short[Math.min(recent.length + CHUNK, CHUNK + CONTEXT)];
            int keep = sound.length - CHUNK;
            System.arraycopy(recent, recent.length - keep, sound, 0, keep);
            System.arraycopy(chunk, 0, sound, keep, CHUNK);
            recent = sound;
            long t0 = System.nanoTime();
            for (float[] row : melspectrogram(sound)) { mels.addLast(row); if (mels.size() > MEL_WINDOW) mels.removeFirst(); }
            long t1 = System.nanoTime();
            features.addLast(embed(new ArrayList<>(mels)));
            while (features.size() > FEATURE_KEEP) features.removeFirst();
            long t2 = System.nanoTime();
            float[] scores = new float[words.length];
            for (int i = 0; i < words.length; i++) scores[i] = score(i);
            timing[0] += t1 - t0; timing[1] += t2 - t1; timing[2] += System.nanoTime() - t2;
            return ++scored <= 5 ? new float[words.length] : scores;
        }

        /** Time spent in the three models (for tests), in nanoseconds: spectrogram, features, the word. */
        final long[] timing = new long[3];

        private List<float[]> melspectrogram(short[] sound) throws OrtException {
            FloatBuffer input = FloatBuffer.allocate(sound.length);
            for (short s : sound) input.put(s);
            input.flip();
            try (OnnxTensor tensor = OnnxTensor.createTensor(env, input, new long[] { 1, sound.length });
                 OrtSession.Result result = mel.run(Collections.singletonMap(mel.getInputNames().iterator().next(), tensor))) {
                FloatBuffer out = ((OnnxTensor) result.get(0)).getFloatBuffer();
                List<float[]> rows = new ArrayList<>();
                while (out.remaining() >= MEL_BINS) {
                    float[] row = new float[MEL_BINS];
                    out.get(row);
                    for (int i = 0; i < MEL_BINS; i++) row[i] = row[i] / 10f + 2f;
                    rows.add(row);
                }
                return rows;
            }
        }

        private float[] embed(List<float[]> window) throws OrtException {
            FloatBuffer input = FloatBuffer.allocate(MEL_WINDOW * MEL_BINS);
            for (float[] row : window) input.put(row);
            input.flip();
            try (OnnxTensor tensor = OnnxTensor.createTensor(env, input, new long[] { 1, MEL_WINDOW, MEL_BINS, 1 });
                 OrtSession.Result result = embedding.run(Collections.singletonMap(embedding.getInputNames().iterator().next(), tensor))) {
                FloatBuffer out = ((OnnxTensor) result.get(0)).getFloatBuffer();
                float[] feature = new float[FEATURE];
                out.get(feature);
                return feature;
            }
        }

        private float score(int w) throws OrtException {
            int frames = wordFrames[w];
            FloatBuffer input = FloatBuffer.allocate(frames * FEATURE);
            Iterator<float[]> last = features.descendingIterator();
            float[][] rows = new float[frames][];
            for (int i = frames - 1; i >= 0; i--) rows[i] = last.next();
            for (float[] row : rows) input.put(row);
            input.flip();
            try (OnnxTensor tensor = OnnxTensor.createTensor(env, input, new long[] { 1, frames, FEATURE });
                 OrtSession.Result result = words[w].run(Collections.singletonMap(wordInputs[w], tensor))) {
                return ((OnnxTensor) result.get(0)).getFloatBuffer().get(0);
            }
        }

        @Override
        public void close() {
            for (OrtSession session : new OrtSession[] { mel, embedding }) {
                try { session.close(); } catch (OrtException ignored) { }
            }
            for (OrtSession session : words) {
                try { session.close(); } catch (OrtException ignored) { }
            }
        }
    }

    /**
     * For tests over USB, with no microphone: feeds 16 kHz mono 16-bit PCM files to the same detector and says the
     * highest score, when the word was heard, how long detection took against the sound's length, and the memory used.
     * -Dwake.gain=<x> makes the sound louder or quieter first; "steps" counts the 80 ms steps at or above .5, .2 and .05.
     * adb shell CLASSPATH=<apk> app_process -Djava.library.path=<lib dir> [-Dwake.model=<word model>] / com.jaxels.spot.WakeWord <model dir> <pcm>...
     */
    public static void main(String[] args) throws Exception {
        File dir = new File(args[0]);
        long start = System.nanoTime();
        Detector detector = new Detector(Files.readAllBytes(new File(dir, "melspectrogram.onnx").toPath()),
            Files.readAllBytes(new File(dir, "embedding_model.onnx").toPath()), Files.readAllBytes(new File(dir, System.getProperty("wake.model", HEY_MODEL)).toPath()));
        System.out.printf(Locale.ROOT, "models loaded in %.1f s, memory %s%n", (System.nanoTime() - start) / 1e9, rss());
        for (int i = 1; i < args.length; i++) {
            byte[] bytes = Files.readAllBytes(new File(args[i]).toPath());
            short[] pcm = new short[bytes.length / 2];
            ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(pcm);
            float gain = Float.parseFloat(System.getProperty("wake.gain", "1"));
            for (int k = 0; k < pcm.length; k++) pcm[k] = (short) Math.max(-32768, Math.min(32767, Math.round(pcm[k] * gain)));
            int[] steps = new int[3];
            detector.reset();
            long began = System.nanoTime();
            float best = 0;
            String at = "never";
            short[] chunk = new short[Detector.CHUNK];
            for (int offset = 0; offset + Detector.CHUNK <= pcm.length; offset += Detector.CHUNK) {
                System.arraycopy(pcm, offset, chunk, 0, Detector.CHUNK);
                float score = detector.feed(chunk)[0];
                best = Math.max(best, score);
                if (score >= .5f) steps[0]++;
                if (score >= .2f) steps[1]++;
                if (score >= .05f) steps[2]++;
                if (score >= (System.getProperty("wake.model", HEY_MODEL).equals(HEY_MODEL) ? HEY_THRESHOLD : THRESHOLD) && at.equals("never")) at = String.format(Locale.ROOT, "at %.2f s", (offset + Detector.CHUNK) / (double) RATE);
            }
            double sound = pcm.length / (double) RATE, took = (System.nanoTime() - began) / 1e9;
            System.out.printf(Locale.ROOT, "%-22s best %.3f, heard %s, steps %d/%d/%d (%.1f s of sound took %.2f s)%n", new File(args[i]).getName(), best, at,
                steps[0], steps[1], steps[2], sound, took);
        }
        System.out.printf(Locale.ROOT, "time in the models: spectrogram %.2f s, features %.2f s, word %.2f s%n",
            detector.timing[0] / 1e9, detector.timing[1] / 1e9, detector.timing[2] / 1e9);
        System.out.println("memory " + rss());
        detector.close();
    }

    private static String rss() {
        try {
            for (String line : Files.readAllLines(new File("/proc/self/status").toPath())) {
                if (line.startsWith("VmRSS")) return line.replaceAll("\\s+", " ").substring(6).trim();
            }
        } catch (IOException ignored) { }
        return "?";
    }
}
