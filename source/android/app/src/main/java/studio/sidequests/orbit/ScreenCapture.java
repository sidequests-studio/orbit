package studio.sidequests.orbit;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Log;
import android.view.Display;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.function.Consumer;

/**
 * 0.75.0 (feedback: "i can't share my screen", then "Yes, build it"): shares the phone's screen in a call. A WebView
 * can't capture the screen, so the app does (Android's MediaProjection, while the call's foreground service runs) and
 * hands the page each frame as a JPEG. The page makes them the share's video track (client/androidApp.ts), so a call —
 * direct or through the server, end-to-end encrypted — carries it like a PC's share.
 */
final class ScreenCapture {
    private static final int QUALITY = 70;
    /** A still screen sends nothing new: the last frame again now and then, so someone who starts watching sees it. */
    private static final long REPEAT_MS = 1000;

    private final Context context;
    private final MediaProjection projection;
    private final Consumer<byte[]> frames;
    private final Runnable ended;
    private final int longestSide;
    private final long frameMs;
    private final HandlerThread thread = new HandlerThread("orbit-screen");
    private final DisplayManager displays;
    // Everything below is only touched on the capture thread (`thread`), from start to finish.
    private Handler handler;
    private ImageReader reader;
    private VirtualDisplay display;
    private Image newest; // the newest picture, kept until the next frame is due
    private Bitmap frame;
    private byte[] rows;
    private int width;
    private int height;
    private byte[] last;
    private boolean warned;
    private long sentAt;
    private boolean stopped;

    private final DisplayManager.DisplayListener rotation = new DisplayManager.DisplayListener() {
        @Override
        public void onDisplayChanged(int id) {
            if (id == Display.DEFAULT_DISPLAY) resize();
        }

        @Override
        public void onDisplayAdded(int id) {}

        @Override
        public void onDisplayRemoved(int id) {}
    };

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (stopped) return;
            long now = SystemClock.uptimeMillis();
            if (newest != null) {
                byte[] jpeg = jpeg(newest);
                newest.close();
                newest = null;
                if (jpeg != null) {
                    last = jpeg;
                    send(now);
                }
            } else if (last != null && now - sentAt >= REPEAT_MS) {
                send(now);
            }
            handler.postDelayed(this, frameMs);
        }
    };

    ScreenCapture(
            Context context,
            MediaProjection projection,
            int longestSide,
            int fps,
            Consumer<byte[]> frames,
            Runnable ended) {
        this.context = context;
        this.projection = projection;
        this.longestSide = longestSide;
        this.frameMs = 1000L / Math.max(1, fps);
        this.frames = frames;
        this.ended = ended;
        this.displays = context.getSystemService(DisplayManager.class);
    }

    void start() {
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(this::begin);
    }

    private void begin() {
        try {
            capture();
        } catch (RuntimeException refused) {
            Log.w("Orbit", "Screen capture could not start", refused);
            finish();
        }
    }

    private void capture() {
        // Android 14 wants the callback before the capture starts. Android's own "Stop sharing" ends up here.
        projection.registerCallback(
                new MediaProjection.Callback() {
                    @Override
                    public void onStop() {
                        stop();
                    }
                },
                handler);
        int[] size = size();
        width = size[0];
        height = size[1];
        reader = newReader();
        display = projection.createVirtualDisplay(
                "Orbit screen share",
                width,
                height,
                context.getResources().getDisplayMetrics().densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.getSurface(),
                null,
                handler);
        displays.registerDisplayListener(rotation, handler);
        handler.post(tick);
    }

    /**
     * From any thread. The capture stops at once (the call's service may be going away); the rest is tidied on the
     * capture thread, which then tells the call service (and so the page) that the share ended.
     */
    void stop() {
        try {
            projection.stop();
        } catch (RuntimeException alreadyStopped) {
            // fine
        }
        if (handler == null || !handler.post(this::finish)) finish();
    }

    private void finish() {
        if (stopped) return;
        stopped = true;
        displays.unregisterDisplayListener(rotation);
        if (newest != null) newest.close();
        newest = null;
        if (display != null) display.release();
        if (reader != null) reader.close();
        try {
            projection.stop();
        } catch (RuntimeException alreadyStopped) {
            // fine
        }
        thread.quitSafely();
        ended.run();
    }

    private ImageReader newReader() {
        // One picture kept for the next frame, one being drawn, one spare.
        ImageReader next = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3);
        next.setOnImageAvailableListener(this::copy, handler);
        return next;
    }

    /** The phone turned: the capture turns with it. */
    private void resize() {
        if (stopped || display == null) return;
        int[] size = size();
        if (size[0] == width && size[1] == height) return;
        width = size[0];
        height = size[1];
        if (newest != null) newest.close(); // its reader is going
        newest = null;
        ImageReader old = reader;
        reader = newReader();
        display.resize(width, height, context.getResources().getDisplayMetrics().densityDpi);
        display.setSurface(reader.getSurface());
        old.close();
    }

    /** The screen at most `longestSide` on its long side, in even numbers (video encoders want them). */
    @SuppressWarnings("deprecation")
    private int[] size() {
        Point real = new Point();
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealSize(real);
        float scale = Math.min(1f, (float) longestSide / Math.max(real.x, real.y));
        return new int[] {even(real.x * scale), even(real.y * scale)};
    }

    private static int even(float value) {
        return Math.max(2, Math.round(value / 2) * 2);
    }

    /** A new picture: kept (the one before it let go) until the next frame is due — only those get copied. */
    private void copy(ImageReader source) {
        Image image;
        try {
            image = source.acquireLatestImage();
        } catch (RuntimeException busy) {
            return;
        }
        if (image == null) return;
        if (stopped || source != reader) {
            image.close();
            return;
        }
        if (newest != null) newest.close();
        newest = image;
    }

    /**
     * The picture as a JPEG. Rows are copied one by one: Android pads them (row stride), and on some phones the last
     * row isn't padded, which a copy of the whole buffer refuses.
     */
    private byte[] jpeg(Image image) {
        try {
            int w = image.getWidth();
            int h = image.getHeight();
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int stride = plane.getRowStride();
            int rowBytes = w * plane.getPixelStride();
            if (rows == null || rows.length != rowBytes * h) rows = new byte[rowBytes * h];
            for (int y = 0; y < h; y++) {
                buffer.position(y * stride);
                buffer.get(rows, y * rowBytes, rowBytes);
            }
            if (frame == null || frame.getWidth() != w || frame.getHeight() != h) {
                frame = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            }
            frame.copyPixelsFromBuffer(ByteBuffer.wrap(rows));
            ByteArrayOutputStream out = new ByteArrayOutputStream(64 * 1024);
            frame.compress(Bitmap.CompressFormat.JPEG, QUALITY, out);
            return out.toByteArray();
        } catch (RuntimeException odd) {
            if (!warned) Log.w("Orbit", "A shared screen frame could not be read", odd);
            warned = true;
            return null;
        }
    }

    private void send(long now) {
        sentAt = now;
        frames.accept(last);
    }
}
