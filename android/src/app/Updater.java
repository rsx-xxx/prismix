package app.prismix.band;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.app.PendingIntent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Keeps the phone app current: looks for a newer GitHub release now and then, downloads its APK quietly and, when the user agrees,
 * hands it to the system installer (which replaces the app in place; Android 12+ skips the confirmation for a repeat update).
 * Only the project's own release assets are fetched, and only an APK signed with this app's own key is ever offered.
 */
final class Updater {
    private static final String REPO = "rsx-xxx/prismix";
    private static final String API = "https://api.github.com/repos/" + REPO + "/releases?per_page=30";
    private static final String ALLOWED = "https://github.com/" + REPO + "/releases/download/";
    private static final String ASSET = "Prismix.apk";
    private static final long EVERY = 6L * 60 * 60 * 1000;
    private static final ExecutorService POOL = Executors.newSingleThreadExecutor();

    private static boolean busy;
    private static String readyVersion;
    private static File readyFile;
    private static long checkedAt;

    private Updater() { }

    /** Looks for a release (at most every few hours) and tells the activity when one is downloaded and ready to install. */
    static void check(final Main m) { check(m, false, false); }

    /** `asked`: the user wants to know now, so the wait between looks is skipped and every outcome is told. */
    static void check(final Main m, final boolean asked) { check(m, asked, asked); }

    /** `force`: skip the wait between looks (e.g. the host we just connected to is newer than this app). */
    static synchronized void check(final Main m, final boolean asked, final boolean force) {
        if (busy) { if (asked) Main.toast(m, "An update is already being downloaded"); return; }
        if (readyFile != null && readyFile.isFile()) { m.updateReady(readyVersion); return; }
        long now = System.currentTimeMillis();
        SharedPreferences prefs = m.getSharedPreferences("band", Context.MODE_PRIVATE);
        long last = Math.max(checkedAt, prefs.getLong("updChecked", 0));
        if (!force && now - last < EVERY && now >= last) return;
        if (asked) Main.toast(m, "Checking for updates…");
        checkedAt = now;
        prefs.edit().putLong("updChecked", now).apply();
        busy = true;
        final Context app = m.getApplicationContext();
        POOL.execute(() -> {
            try {
                String found = run(app, m);
                if (asked && found == null) Main.toast(app, "Prismix " + version(app) + " is the latest version");
            } catch (Exception e) {
                checkedAt = 0; // a failed look (offline, or Wi-Fi without internet) is retried at the next start
                prefs.edit().remove("updChecked").apply();
                if (asked) Main.toast(app, "Could not check for updates");
            } finally {
                synchronized (Updater.class) { busy = false; }
            }
        });
    }

    static boolean isNewer(String candidate, String current) {
        int[] a = parse(candidate), b = parse(current);
        return a != null && b != null && compare(a, b) > 0;
    }

    private static String version(Context ctx) throws PackageManager.NameNotFoundException {
        return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
    }

    /** Returns the newer version now ready to install, or null when this one is the latest. */
    private static String run(Context ctx, Main m) throws Exception {
        String current = version(ctx);
        JSONArray all = new JSONArray(fetch(API));
        int[] best = null;
        JSONObject pick = null;
        for (int i = 0; i < all.length(); i++) {
            JSONObject r = all.getJSONObject(i);
            int[] v = parse(r.optString("tag_name"));
            if (v == null || r.optBoolean("draft") || r.optBoolean("prerelease") || asset(r) == null) continue;
            if (best == null || compare(v, best) > 0) { best = v; pick = r; }
        }
        File dir = new File(ctx.getCacheDir(), "update");
        if (pick == null || compare(best, parse(current)) <= 0) { wipe(dir, null); return null; }
        String version = pick.getString("tag_name").replaceFirst("^v", "");
        JSONObject a = asset(pick);
        String url = a.getString("browser_download_url");
        if (!url.startsWith(ALLOWED)) throw new IllegalStateException("unexpected download address");
        File apk = new File(dir, "Prismix-" + version + ".apk");
        wipe(dir, apk);
        if (!apk.isFile()) {
            dir.mkdirs();
            File part = new File(dir, apk.getName() + ".part");
            String digest = a.optString("digest", "");
            download(url, part, digest.startsWith("sha256:") ? digest.substring(7) : null);
            if (!part.renameTo(apk)) throw new IllegalStateException("cannot keep the download");
        }
        if (!trusted(ctx, apk)) { apk.delete(); throw new IllegalStateException("signed with another key"); }
        synchronized (Updater.class) { readyFile = apk; readyVersion = version; }
        m.updateReady(version);
        return version;
    }

    private static JSONObject asset(JSONObject release) {
        JSONArray a = release.optJSONArray("assets");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null && ASSET.equals(o.optString("name"))) return o;
        }
        return null;
    }

    private static String fetch(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setRequestProperty("User-Agent", "prismix-android");
        try (InputStream in = c.getInputStream()) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } finally { c.disconnect(); }
    }

    private static void download(String url, File dest, String sha256) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(30000);
        c.setRequestProperty("User-Agent", "prismix-android");
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = c.getInputStream(); OutputStream out = new java.io.FileOutputStream(dest)) {
            if (c.getResponseCode() != 200) throw new IllegalStateException("download answered " + c.getResponseCode());
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) { out.write(buf, 0, n); md.update(buf, 0, n); }
        } finally { c.disconnect(); }
        if (sha256 != null && !hex(md.digest()).equalsIgnoreCase(sha256)) { dest.delete(); throw new IllegalStateException("checksum mismatch"); }
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    /** The package is ours and signed with the key of the installed app; Android would refuse anything else anyway, and this keeps the offer honest. */
    private static boolean trusted(Context ctx, File apk) {
        try {
            PackageManager pm = ctx.getPackageManager();
            int flag = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo mine = pm.getPackageInfo(ctx.getPackageName(), flag);
            PackageInfo theirs = pm.getPackageArchiveInfo(apk.getPath(), flag);
            if (theirs == null || !ctx.getPackageName().equals(theirs.packageName)) return false;
            Set<Signature> a = signers(mine), b = signers(theirs);
            return !a.isEmpty() && a.equals(b);
        } catch (Exception e) { return false; }
    }

    private static Set<Signature> signers(PackageInfo p) {
        Set<Signature> s = new HashSet<>();
        Signature[] list = null;
        if (Build.VERSION.SDK_INT >= 28) {
            if (p.signingInfo != null) list = p.signingInfo.getApkContentsSigners();
        } else {
            list = p.signatures;
        }
        if (list != null) for (Signature g : list) s.add(g);
        return s;
    }

    /** Streams the downloaded APK into an installer session. The system takes over from here (confirmation, replace, close). */
    static void install(final Context ctx) {
        final File apk;
        synchronized (Updater.class) { apk = readyFile; }
        if (apk == null || !apk.isFile()) return;
        final Context app = ctx.getApplicationContext();
        POOL.execute(() -> {
            try {
                PackageInstaller pi = app.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                p.setAppPackageName(app.getPackageName());
                if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                int id = pi.createSession(p);
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("prismix", 0, apk.length())) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                        s.fsync(out);
                    }
                    Intent result = new Intent(app, UpdateResult.class).setPackage(app.getPackageName());
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    s.commit(PendingIntent.getBroadcast(app, id, result, flags).getIntentSender());
                }
            } catch (Exception e) {
                failed(app, e.getMessage());
            }
        });
    }

    /** The installer said no (or the session broke): forget the download so the next look fetches a fresh one. */
    static void failed(Context ctx, String why) {
        synchronized (Updater.class) {
            if (readyFile != null) readyFile.delete();
            readyFile = null;
            readyVersion = null;
            checkedAt = 0;
        }
        Main.toast(ctx, "Update did not install" + (why == null || why.isEmpty() ? "" : ": " + why));
    }

    private static void wipe(File dir, File keep) {
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) if (!f.equals(keep)) f.delete();
    }

    static int[] parse(String tag) {
        if (tag == null) return null;
        String t = tag.trim().replaceFirst("^v", "");
        if (!t.matches("\\d+(\\.\\d+)*")) return null;
        String[] parts = t.split("\\.");
        int[] v = new int[parts.length];
        for (int i = 0; i < parts.length; i++) {
            try { v[i] = Integer.parseInt(parts[i]); } catch (NumberFormatException e) { return null; }
        }
        return v;
    }

    static int compare(int[] a, int[] b) {
        if (a == null || b == null) return 0;
        for (int i = 0; i < Math.max(a.length, b.length); i++) {
            int x = i < a.length ? a[i] : 0, y = i < b.length ? b[i] : 0;
            if (x != y) return x < y ? -1 : 1;
        }
        return 0;
    }
}
