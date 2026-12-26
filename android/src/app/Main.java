package app.prismix.band;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.Icon;
import android.graphics.drawable.RippleDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.http.SslError;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.format.DateUtils;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Shell around the host's /remote page. On launch it finds hosts on its own with mDNS (_prismix._tcp) and a /24 sweep
 * in parallel: one host is joined directly, several are listed with their connection history. The WebView trusts the
 * host's self-signed cert for that host only. The screen stays on only while something plays.
 *
 * The process is bound to the Wi-Fi network, so a VPN or per-app proxy on the phone (Cloudflare WARP and the like) does
 * not swallow traffic to the local network. A host can be given by address or by name (prismix.local); connecting
 * shows progress until the page is really there instead of a black screen.
 */
public class Main extends Activity {
    private static final String BG = "#121110";
    static final int PORT = 8443;
    private static final String SERVICE = "_prismix._tcp.";
    private static final String JOIN = "joinHost";
    private static final String HOSTS_CHANNEL = "hosts";

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Map<String, Host> found = new LinkedHashMap<>(); // address -> host
    private boolean listing; // the host list is on screen: late arrivals refresh it
    private SharedPreferences prefs;
    private WebView web;
    private LinearLayout panel;
    private ScrollView scroll; // the screens can outgrow a small phone, especially with the keyboard up
    private String host = "";
    private int gen;
    private ConnectivityManager cm;
    private Network wifi;
    private ConnectivityManager.NetworkCallback wifiCallback;
    private boolean netReady; // Wi-Fi bound, or we gave up waiting for it
    private final java.util.List<Runnable> afterNet = new java.util.ArrayList<>(); // every waiter runs: a later request must not drop an earlier one
    private String wantName; // a name the user typed, looked for among the discovered hosts
    private boolean connecting; // the page is loading behind the progress screen
    private boolean cloudMode; // the web view shows the band cloud player, not a LAN host
    private NsdManager nsd;
    private NsdManager.DiscoveryListener nsdListener;
    private FrameLayout root;
    private Nearby nearby; // looks for a LAN host while the cloud player or fallback screen is on
    private String watchHost; // last host that failed to connect: watched in the background
    private Host pending; // a host the user has not yet been offered to switch to
    private final Set<String> declined = new HashSet<>(); // hosts the user said "not now" to, until the app is closed
    private LinearLayout cards; // offers at the bottom of the screen, stacked
    private View suggestion;
    private View updateCard;
    private final Set<String> updateDeclined = new HashSet<>(); // versions the user said "later" to, until the app is closed
    private boolean resumed;
    private ExecutorService pool;
    private static Main current;

    /** A locally built APK may carry a member invite: take it once, so signing out stays signed out. */
    private void importEmbeddedInvite() {
        if (prefs.getBoolean("embeddedDone", false)) return;
        String invite = Embedded.invite(this);
        if (invite == null) return;
        try {
            Cloud.save(prefs, Cloud.parse(invite, ""));
            prefs.edit().putBoolean("embeddedDone", true).apply();
        } catch (Cloud.Failure e) { /* a bad embedded invite: the sign-in screen is still there */ }
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        current = this;
        setVolumeControlStream(android.media.AudioManager.STREAM_MUSIC);
        bars(BG, false);
        prefs = getSharedPreferences("band", MODE_PRIVATE);
        importEmbeddedInvite();
        nearby = new Nearby(this, this::onNearby);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor(BG));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setUseWideViewPort(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        if (Build.VERSION.SDK_INT >= 26) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setWebChromeClient(new Chrome(this));
        web.setWebViewClient(new Client(this));
        web.addJavascriptInterface(new Bridge(this), "Android");

        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER_HORIZONTAL);
        // Limit the connection form width on tablets, including after rotation or multi-window resizing.
        panel.addOnLayoutChangeListener((v, l, t, r, bottom, ol, ot, oright, ob) -> {
            int inset = Math.max(dp(28), (r - l - dp(520)) / 2);
            if (v.getPaddingLeft() != inset) v.setPadding(inset, dp(96), inset, dp(28));
        });
        panel.setBackgroundColor(Color.parseColor(BG));

        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor(BG));
        scroll.addView(panel, new FrameLayout.LayoutParams(-1, -2));

        root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        root.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
        cards = new LinearLayout(this);
        cards.setOrientation(LinearLayout.VERTICAL);
        cards.setClipChildren(false);
        cards.setClipToPadding(false);
        cards.setPadding(dp(12), 0, dp(12), dp(16));
        root.addView(cards, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        setContentView(root);
        bindWifi();
        Intent first = getIntent();
        boolean plain = first == null || (first.getData() == null && first.getStringExtra(JOIN) == null);
        if (!(plain && resume())) open(first);
        Updater.check(this);
    }

    /** True while the last way of playing is being reopened by itself: if it cannot be, the main menu shows instead of that mode's own error. */
    private boolean resuming;

    /**
     * A plain start opens what was used last (a host, the band cloud or the saved songs) instead of the main menu. Anything that
     * cannot be reached (host gone, cloud down, nothing saved) falls through to the menu, which searches for hosts as before.
     */
    private boolean resume() {
        String mode = prefs.getString("mode", "");
        if ("host".equals(mode)) {
            String a = prefs.getString("host", "");
            if (a.isEmpty() || !isLocal(a)) return false;
            if (prefs.getBoolean("hostFailed", false)) {
                watchHost = a;
                return false;
            }
            go(a); // a host that does not answer lands on the menu by itself
            return true;
        }
        if ("cloud".equals(mode)) {
            Cloud.Credential c = Cloud.load(prefs);
            if (c == null) return false;
            resuming = true;
            openCloud(c);
            return true;
        }
        if ("offline".equals(mode) && Offline.list(getApplicationContext()).length() > 0) {
            goOffline();
            return true;
        }
        return false;
    }

    /** Pins this process to the Wi-Fi network: a VPN owns the default route, but the host is on the local network. */
    private void bindWifi() {
        try {
            cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            NetworkRequest req = new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build();
            wifiCallback = new Wifi(this);
            cm.requestNetwork(req, wifiCallback);
        } catch (RuntimeException e) {
            wifiCallback = null; // no Wi-Fi API: the default route has to do
        }
        ui.postDelayed(this::netUp, 1500); // mobile data only, or no answer: do not wait for it
    }

    /** Wi-Fi came back (maybe another network): if the host on screen is gone from it, search again instead of waiting forever. */
    private void recheck() {
        final String a = host;
        if (a.isEmpty() || web.getVisibility() != View.VISIBLE || connecting) return;
        final int g = gen;
        new Thread(() -> {
            Host h = null;
            for (int i = 0; i < 3 && h == null; i++) {
                if (i > 0) { try { Thread.sleep(1500); } catch (InterruptedException e) { return; } }
                h = hello(a);
            }
            final boolean gone = h == null;
            ui.post(() -> { if (gone && g == gen && a.equals(host) && web.getVisibility() == View.VISIBLE) discover(); });
        }, "recheck").start();
    }

    private boolean shouldWatchNearby() {
        return (cloudMode && web.getVisibility() == View.VISIBLE) || (watchHost != null && !connecting && host.isEmpty());
    }

    /** A new Wi-Fi network: look again for a host, if we are watching in the background. */
    private void rewatch() {
        if (shouldWatchNearby()) nearby.watch();
    }

    private void netUp() {
        netReady = true;
        java.util.List<Runnable> rs = new java.util.ArrayList<>(afterNet);
        afterNet.clear();
        for (Runnable r : rs) r.run();
    }

    /** Runs `r` once the Wi-Fi binding is in place (or given up on), so the first probes already take the right route. */
    PermissionRequest micRequest;
    volatile boolean volKeys;

    /** While the remote page is up, the volume buttons move the song's master volume (like Spotify) instead of the system slider. */
    @Override
    public boolean onKeyDown(int key, android.view.KeyEvent e) {
        if (volKeys && web.getVisibility() == View.VISIBLE && (key == android.view.KeyEvent.KEYCODE_VOLUME_UP || key == android.view.KeyEvent.KEYCODE_VOLUME_DOWN)) {
            web.evaluateJavascript("window.prismixVolumeKey&&prismixVolumeKey(" + (key == android.view.KeyEvent.KEYCODE_VOLUME_UP ? 1 : -1) + ")", null);
            return true;
        }
        return super.onKeyDown(key, e);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        refreshPerms();
        if (code == 4) askSpecial(); // "Allow everything": the runtime grants are in, the settings-page ones follow
        if (code != 3 || micRequest == null) return;
        PermissionRequest req = micRequest;
        micRequest = null;
        if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) req.grant(req.getResources()); else req.deny();
    }

    // ── what the app needs, for the page's setup card ──
    // {id, label, why}: runtime grants first (one system dialog can ask for all of them), then the settings pages.
    private static final String[][] RUNTIME = {
        {"mic", "android.permission.RECORD_AUDIO", "Microphone", "Tuner and following a live drummer"},
        {"camera", "android.permission.CAMERA", "Camera", "Scanning a QR code to join a host or band"},
        {"notify", "android.permission.POST_NOTIFICATIONS", "Notifications", "Playback controls and the host's invitation"},
    };

    private boolean runtimeOn(String p) {
        return Build.VERSION.SDK_INT < 23 || (p.endsWith("POST_NOTIFICATIONS") && Build.VERSION.SDK_INT < 33) || checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean batteryOn() {
        if (Build.VERSION.SDK_INT < 23) return true;
        android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
        return pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    String permState() {
        org.json.JSONArray a = new org.json.JSONArray();
        try {
            for (String[] r : RUNTIME) {
                if (r[0].equals("notify") && Build.VERSION.SDK_INT < 33) continue;
                a.put(new org.json.JSONObject().put("id", r[0]).put("label", r[2]).put("why", r[3]).put("granted", runtimeOn(r[1])));
            }
            if (Build.VERSION.SDK_INT >= 23) a.put(new org.json.JSONObject().put("id", "battery").put("label", "Keep playing in the background")
                    .put("why", "Without this the phone may stop the music when the screen is off").put("granted", batteryOn()));
        } catch (org.json.JSONException ignored) { /* literals only */ }
        return a.toString();
    }

    void refreshPerms() {
        ui.post(() -> web.evaluateJavascript("window.prismixPerms&&prismixPerms()", null));
    }

    /** One row's button: ask in the system dialog, or, when Android will not ask again, open this app's own settings page. */
    void grantPerm(String id) {
        ui.post(() -> {
            try {
                if (id.equals("battery")) {
                    try { startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
                    catch (RuntimeException e) { startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
                    return;
                }
                for (String[] r : RUNTIME) {
                    if (!r[0].equals(id)) continue;
                    boolean asked = prefs.getBoolean("asked:" + id, false);
                    if (asked && !shouldShowRequestPermissionRationale(r[1])) { appSettings(); return; } // denied for good: only the settings page can change it
                    prefs.edit().putBoolean("asked:" + id, true).apply();
                    requestPermissions(new String[] { r[1] }, 5);
                    return;
                }
            } catch (RuntimeException e) { appSettings(); }
        });
    }

    /** "Allow everything": every missing runtime grant in a single system dialog, then the battery exemption. */
    void grantAll() {
        ui.post(() -> {
            java.util.ArrayList<String> need = new java.util.ArrayList<>();
            for (String[] r : RUNTIME) {
                if (r[0].equals("notify") && Build.VERSION.SDK_INT < 33) continue;
                if (!runtimeOn(r[1])) { need.add(r[1]); prefs.edit().putBoolean("asked:" + r[0], true).apply(); }
            }
            if (!need.isEmpty() && Build.VERSION.SDK_INT >= 23) requestPermissions(need.toArray(new String[0]), 4);
            else askSpecial();
        });
    }

    private void askSpecial() {
        if (!batteryOn()) grantPerm("battery");
    }

    private void appSettings() {
        try { startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); }
        catch (RuntimeException e) { /* no such screen on this ROM */ }
    }

    private void whenNet(Runnable r) {
        if (netReady) r.run(); else afterNet.add(r);
    }

    /** Notifications need a grant on Android 13+; battery savers kill a silent background app, so ask once to be exempt. */
    private void ask() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED
                && !prefs.getBoolean("notifAsked", false)) {
            prefs.edit().putBoolean("notifAsked", true).apply(); // the page reports media every few seconds: never nag
            requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 1);
            return;
        }
        if (Build.VERSION.SDK_INT >= 23 && !prefs.getBoolean("batteryAsked", false)) {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
            if (!pm.isIgnoringBatteryOptimizations(getPackageName())) {
                prefs.edit().putBoolean("batteryAsked", true).apply();
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                } catch (RuntimeException e) { /* no such screen on this ROM */ }
            }
        }
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        open(i);
    }

    /** A scanned QR / link carries the host; otherwise discover. */
    private void open(Intent i) {
        String join = i == null ? null : i.getStringExtra(JOIN);
        if (join != null) { // the "Connect" button of the host notification
            i.removeExtra(JOIN);
            clearSuggestion();
            go(join);
            return;
        }
        Uri d = i == null ? null : i.getData();
        String h = d == null ? null : d.getHost();
        if (h == null) { discover(); return; }
        i.setData(null); // consumed: a recreated activity or a return from recents must not replay a one-time invite
        if ("prismix".equals(d.getScheme()) && "join".equals(h)) { // an invite opened from the join page: sign in at once
            String o = d.getQueryParameter("o"), t = d.getQueryParameter("t");
            if (o != null && t != null) { signInCloud(o + "/join?t=" + t, "", null, null); return; }
        }
        if ("https".equals(d.getScheme()) && "/join".equals(d.getPath())) { // a band cloud invite link tapped anywhere: open it in the app
            signInCloud(d.toString(), "", null, null);
            return;
        }
        // Android's resolver often cannot do mDNS: a `name.local` link carries the address in ?ip= for that case.
        String ip = d.getQueryParameter("ip");
        if (h.endsWith(".local") && ip != null && !ip.isEmpty()) go(ip);
        else connect(h);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        refreshPerms(); // back from a settings page: show what was just allowed
        Updater.check(this); // throttled; also brings back a ready update card that was hidden behind another one
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(HOST_NOTE);
        if (shouldWatchNearby()) {
            nearby.watch(); // the network may have changed while we were away
            if (pending != null) suggest(pending);
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        nearby.stop();
        stopSearch();
        if (cm != null && wifiCallback != null) {
            try { cm.unregisterNetworkCallback(wifiCallback); cm.bindProcessToNetwork(null); } catch (RuntimeException e) { /* gone */ }
        }
        stopService(new Intent(this, MediaService.class));
        if (current == this) current = null;
        super.onDestroy();
    }

    /** Runs a button press from the notification in the page. */
    static void js(String op, double arg) {
        Main m = current;
        if (m != null) m.ui.post(() -> m.web.evaluateJavascript("window.__media&&window.__media('" + op + "'," + arg + ")", null));
    }

    static void post(Runnable r) {
        Main m = current;
        if (m != null) m.ui.post(r);
    }

    /** Runs a script in the page, if there is one. */
    static void eval(final String script) {
        Main m = current;
        if (m != null) m.ui.post(() -> m.web.evaluateJavascript(script, null));
    }

    /** The signed-in band cloud member credential, if any. */
    static Cloud.Credential cloud() {
        Main m = current;
        return m == null ? null : Cloud.load(m.prefs);
    }

    static String hostName() {
        Main m = current;
        return m == null ? "" : m.host;
    }

    /** A Prismix computer on the network: stable id, the name its owner gave it, current address. */
    static class Host {
        final String addr, id, name, domain, version;
        Host(String addr, String id, String name, String domain, String version) {
            this.addr = addr; this.id = id; this.name = name; this.domain = domain; this.version = version;
        }
    }

    private void keepAwake(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private JSONObject history() {
        try { return new JSONObject(prefs.getString("history", "{}")); } catch (JSONException e) { return new JSONObject(); }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void bars(String bg, boolean darkIcons) {
        int c = Color.parseColor(bg);
        getWindow().setStatusBarColor(c);
        getWindow().setNavigationBarColor(c);
        int f = 0;
        if (darkIcons && Build.VERSION.SDK_INT >= 23) f |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (darkIcons && Build.VERSION.SDK_INT >= 26) f |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        getWindow().getDecorView().setSystemUiVisibility(f);
    }

    /** What the web UI can ask of the shell. */
    private static class Bridge {
        private final Main m;
        Bridge(Main m) { this.m = m; }
        @JavascriptInterface public String deviceName() { return Build.MODEL == null ? "" : Build.MODEL; }
        @JavascriptInterface public String appVersion() {
            try { return m.getPackageManager().getPackageInfo(m.getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
        }
        /** The page may ask for /phone/stems/...: stems kept on this phone or in its band cloud. */
        @JavascriptInterface public boolean phoneStems() { return true; }
        @JavascriptInterface public void checkUpdate() { m.ui.post(m::checkUpdate); }
        @JavascriptInterface public void setBars(final String bg, final boolean darkIcons) {
            m.ui.post(() -> { try { m.bars(bg, darkIcons); m.web.setBackgroundColor(Color.parseColor(bg)); } catch (RuntimeException e) { /* bad colour */ } });
        }
        @JavascriptInterface public boolean media(String title, String artist, boolean playing, long pos, long dur, float rate, String art) {
            Intent i = new Intent(m, MediaService.class).putExtra("title", title).putExtra("artist", artist).putExtra("playing", playing)
                    .putExtra("pos", pos).putExtra("dur", dur).putExtra("rate", rate).putExtra("art", art);
            m.ui.post(m::ask);
            m.ui.post(() -> m.keepAwake(playing));
            try {
                if (Build.VERSION.SDK_INT >= 26) m.startForegroundService(i); else m.startService(i);
                return true;
            } catch (RuntimeException e) { return false; /* started from the background: the page retries */ }
        }
        /** The remote page asks to get the phone's volume buttons as master-volume steps. */
        @JavascriptInterface public void volumeKeys(boolean on) { m.volKeys = on; }
        @JavascriptInterface public void tap() {
            m.ui.post(() -> m.web.performHapticFeedback(android.view.HapticFeedbackConstants.KEYBOARD_TAP));
        }
        @JavascriptInterface public void download(String url, String folder) { Saver.save(m.getApplicationContext(), url, folder); }
        /** A file link in the cloud player: saved through the member token, since the page's cookie does not reach a download. */
        @JavascriptInterface public void cloudDownload(String url, String name) { if (m.cloudMode) Saver.saveCloud(m.getApplicationContext(), url, name); }
        /** Saves the page's merged playlists to the band cloud off the page's thread; the answer comes back to window.__plPut(id, status). */
        @JavascriptInterface public void cloudPutPlaylists(final String id, final String json, final String rev) {
            if (!m.cloudMode || id == null || !id.matches("[0-9]{1,9}") || json == null || json.length() > (1 << 20)) return;
            final Cloud.Credential c = Cloud.load(m.prefs);
            if (c == null) return;
            new Thread(() -> Main.eval("window.__plPut&&window.__plPut(" + id + "," + Cloud.putPlaylists(c, json, rev) + ")")).start();
        }
        @JavascriptInterface public void mediaStop() { m.stopService(new Intent(m, MediaService.class)); m.ui.post(() -> m.keepAwake(false)); }
        @JavascriptInterface public void switchHost() { m.ui.post(() -> m.discover()); }
        @JavascriptInterface public String offlineList() { return Offline.list(m.getApplicationContext()).toString(); }
        @JavascriptInterface public void offlineSave(String id, String model, String pin) { Offline.save(m.getApplicationContext(), id, model, pin); }
        @JavascriptInterface public void offlineRefreshTab(String id, String pin) { Offline.refreshTab(m.getApplicationContext(), id, pin); }
        @JavascriptInterface public String permState() { return m.permState(); }
        @JavascriptInterface public void permGrant(String id) { m.grantPerm(id); }
        @JavascriptInterface public void permAll() { m.grantAll(); }
        @JavascriptInterface public void offlineRemove(String id) { Offline.remove(m.getApplicationContext(), id); }
        /** The page's settings (name, part, theme...) live per origin: keep a copy so the offline page starts with them. */
        @JavascriptInterface public void stash(String json) { if (json != null && json.length() < 16384) m.prefs.edit().putString("stash", json).apply(); }
        @JavascriptInterface public String stashed() { return m.prefs.getString("stash", "{}"); }
    }

    private static class Chrome extends WebChromeClient {
        private final Main m;
        Chrome(Main m) { this.m = m; }
        @Override
        public void onProgressChanged(WebView v, int p) { if (p >= 70) m.reveal(); }
        /** The tuner listens through the page's getUserMedia: grant the microphone to our own pages once the user allowed it to the app. */
        @Override
        public void onPermissionRequest(PermissionRequest req) {
            boolean audioOnly = req.getResources().length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(req.getResources()[0]);
            if (!audioOnly) { req.deny(); return; }
            m.ui.post(() -> {
                if (m.checkSelfPermission("android.permission.RECORD_AUDIO") == PackageManager.PERMISSION_GRANTED) { req.grant(req.getResources()); return; }
                m.micRequest = req;
                m.requestPermissions(new String[] { "android.permission.RECORD_AUDIO" }, 3);
            });
        }
        @Override
        public void onPermissionRequestCanceled(PermissionRequest req) { if (m.micRequest == req) m.micRequest = null; }
    }

    private static class Wifi extends ConnectivityManager.NetworkCallback {
        private final Main m;
        Wifi(Main m) { this.m = m; }
        @Override
        public void onAvailable(Network n) {
            m.wifi = n;
            try { m.cm.bindProcessToNetwork(n); } catch (RuntimeException e) { /* keep the default route */ }
            m.ui.post(m::netUp);
            m.ui.post(m::recheck);
            m.ui.post(m::rewatch);
        }

        @Override
        public void onLost(Network n) {
            if (n.equals(m.wifi)) m.wifi = null;
            try { m.cm.bindProcessToNetwork(null); } catch (RuntimeException e) { /* nothing bound */ }
        }
    }

    private static class Client extends WebViewClient {
        private final Main m;
        Client(Main m) { this.m = m; }
        @Override
        public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) { m.volKeys = false; }
        @Override
        public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
            // Self-signed on the LAN: accept only the host we chose.
            String got = Uri.parse(e.getUrl()).getHost();
            if (got != null && got.equals(m.host)) h.proceed(); else h.cancel();
        }

        /** The app is one page: a link inside it never navigates the WebView away (that left the app on a website). Invites go to sign-in, the rest to the browser. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            String h = u.getHost();
            if (CloudApi.HOST.equals(h) || Offline.HOST.equals(h) || (h != null && h.equals(m.host))) return false;
            if ("/join".equals(u.getPath()) && "https".equals(u.getScheme())) {
                m.signInCloud(u.toString(), "", null, null);
            } else if (r.hasGesture() && ("https".equals(u.getScheme()) || "http".equals(u.getScheme()))) {
                try { m.startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (RuntimeException e) { /* no browser */ }
            } else return false;
            return true;
        }

        @Override
        public void onPageFinished(WebView v, String url) {
            m.reveal();
        }

        /** The offline origin is answered from the phone itself; everything else goes to the host. */
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (CloudApi.HOST.equals(u.getHost())) return CloudApi.serve(m.getApplicationContext(), Cloud.load(m.prefs), u.getPath());
            if (u.getHost() != null && u.getHost().equals(m.host) && u.getPath() != null && u.getPath().startsWith(PhoneStems.PREFIX))
                return PhoneStems.serve(m.getApplicationContext(), Cloud.load(m.prefs), u.getPath());
            if (!Offline.HOST.equals(u.getHost())) return null;
            return Offline.serve(m.getApplicationContext(), u.getPath());
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (!r.isForMainFrame()) return;
            if (m.cloudMode) m.cloudDown(); // the cloud is not a host to search for
            else m.discover(); // host moved or went away: look again
        }
    }

    // ── discovery ──

    private void discover() {
        discover(null);
    }

    /** Looks for hosts; with a name, joins the one that answers to it. */
    private void discover(String want) {
        wantName = want;
        connecting = false;
        stopSearch();
        final int g = ++gen;
        found.clear();
        listing = false;
        showSearching();
        whenNet(() -> sweep(g));
        ui.postDelayed(() -> { if (g == gen && (found.isEmpty() || wantName != null)) { stopSearch(); showNone(); } }, 10500);
    }

    private void sweep(final int g) {
        if (g != gen) return;
        pool = Executors.newFixedThreadPool(48);
        final ExecutorService p = pool;
        p.execute(() -> {
            ui.post(() -> { if (g == gen) startNsd(g); });
            String base = subnet();
            if (base == null) return;
            for (int i = 1; i < 255; i++) {
                final String ip = base + i;
                p.execute(() -> {
                    Host h = hello(ip);
                    if (h != null) ui.post(() -> add(g, h));
                });
            }
        });
    }

    private void stopSearch() {
        if (pool != null) { pool.shutdownNow(); pool = null; }
        if (nsd != null && nsdListener != null) {
            try { nsd.stopServiceDiscovery(nsdListener); } catch (RuntimeException e) { /* already stopped */ }
        }
        nsdListener = null;
    }

    private void add(int g, Host h) {
        if (g != gen || found.containsKey(h.addr)) return;
        found.put(h.addr, h);
        if (wantName != null && wantName.equalsIgnoreCase(h.domain)) { go(h.addr); return; }
        if (wantName != null) return; // looking for one particular host
        if (listing) showList();
        else if (found.size() == 1) ui.postDelayed(() -> decide(g), 2000); // give a second host time to answer
    }

    /** One host: join it. Several: always ask, with the history shown. */
    private void decide(int g) {
        if (g != gen) return;
        if (found.size() == 1) { go(found.keySet().iterator().next()); return; }
        listing = true;
        showList();
    }

    private void startNsd(final int g) {
        try {
            nsd = (NsdManager) getSystemService(NSD_SERVICE);
            nsdListener = (NsdManager.DiscoveryListener) listener(NsdManager.DiscoveryListener.class, g);
            nsd.discoverServices(SERVICE, NsdManager.PROTOCOL_DNS_SD, nsdListener);
        } catch (RuntimeException e) {
            nsdListener = null; // the sweep still covers us
        }
    }

    // d8 8.2 crashes on classes that implement the NsdManager listener interfaces, so use dynamic proxies.
    private Object listener(Class<?> type, final int g) {
        return java.lang.reflect.Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] { type }, (proxy, m, args) -> {
            String n = m.getName();
            if (n.equals("onServiceFound")) {
                nsd.resolveService((NsdServiceInfo) args[0], (NsdManager.ResolveListener) listener(NsdManager.ResolveListener.class, g));
            } else if (n.equals("onServiceResolved")) {
                InetAddress a = ((NsdServiceInfo) args[0]).getHost();
                if (a instanceof Inet4Address) probe(g, a.getHostAddress());
            } else if (n.equals("hashCode")) {
                return System.identityHashCode(proxy);
            } else if (n.equals("equals")) {
                return proxy == args[0];
            } else if (n.equals("toString")) {
                return "NsdListener";
            }
            return null;
        });
    }

    private void probe(final int g, final String ip) {
        ExecutorService p = pool;
        if (p == null) return;
        p.execute(() -> {
            Host h = hello(ip);
            if (h != null) ui.post(() -> add(g, h));
        });
    }

    /** First private IPv4 prefix ("192.168.1.") of this device, preferring Wi-Fi. */
    static String subnet() {
        String best = null;
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InetAddress a : Collections.list(n.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                    String s = a.getHostAddress();
                    s = s.substring(0, s.lastIndexOf('.') + 1);
                    if (n.getName().startsWith("wlan")) return s;
                    if (best == null) best = s;
                }
            }
        } catch (Exception e) { /* no interfaces */ }
        return best;
    }

    static final TrustManager[] TRUST_ALL = { new X509TrustManager() {
        public void checkClientTrusted(X509Certificate[] c, String t) { }
        public void checkServerTrusted(X509Certificate[] c, String t) { }
        public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    } };

    private static SSLSocketFactory factory;

    /** One socket factory for every call to the host: building an SSLContext per probe made the /24 sweep needlessly slow. */
    static synchronized SSLSocketFactory tls() throws Exception {
        if (factory == null) {
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, TRUST_ALL, new SecureRandom());
            factory = ctx.getSocketFactory();
        }
        return factory;
    }

    /** Only the local network is ever joined: a link or QR from elsewhere must not point the app (and its bridge) at the internet. */
    static boolean isLocal(String ip) {
        if (!ip.matches("\\d{1,3}(\\.\\d{1,3}){3}")) return false;
        String[] p = ip.split("\\.");
        int a = Integer.parseInt(p[0]), b = Integer.parseInt(p[1]);
        if (a > 255 || b > 255 || Integer.parseInt(p[2]) > 255 || Integer.parseInt(p[3]) > 255) return false;
        return a == 10 || a == 127 || (a == 172 && b >= 16 && b < 32) || (a == 192 && b == 168) || (a == 169 && b == 254)
                || (a == 100 && b >= 64 && b < 128); // CGNAT, which Tailscale and some hotspots use
    }

    /** The host answering at this address, else null. Only used to discover, never to send data. */
    static Host hello(String addr) {
        HttpsURLConnection c = null;
        try {
            c = (HttpsURLConnection) new URL("https://" + addr + ":" + PORT + "/remote/hello").openConnection();
            c.setSSLSocketFactory(tls());
            c.setHostnameVerifier((h, s) -> true);
            c.setConnectTimeout(700);
            c.setReadTimeout(1500);
            if (c.getResponseCode() != 200) return null;
            InputStream in = c.getInputStream();
            java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[512];
            int n;
            while ((n = in.read(buf)) > 0 && o.size() < 4096) o.write(buf, 0, n);
            JSONObject j = new JSONObject(o.toString("UTF-8"));
            if (!"prismix".equals(j.optString("app"))) return null;
            return new Host(addr, j.optString("id", addr), j.optString("name", addr), j.optString("domain", ""), j.optString("version", ""));
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    // ── screens ──

    private TextView text(String s, int sp, int color, int bottom) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, 0, 0, dp(bottom));
        return t;
    }

    private Button button(String label, boolean primary) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(primary ? Color.parseColor("#1a1206") : Color.WHITE);
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(Color.parseColor(primary ? "#ff9a3d" : "#2a2724"));
        fill.setCornerRadius(dp(26));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(Color.argb(60, 255, 255, 255)), fill, null));
        b.setStateListAnimator(null);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(52));
        lp.topMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    /** A button with a symbol at its start: `res/drawable/ic_<icon>.xml`, in the colour of the label. */
    private Button button(String label, boolean primary, String icon) {
        Button b = button(label, primary);
        int id = getResources().getIdentifier("ic_" + icon, "drawable", getPackageName()); // the build makes no R class
        Drawable d = id == 0 ? null : getDrawable(id);
        if (d != null) {
            d = d.mutate();
            d.setTint(b.getCurrentTextColor());
            symbol(b, d, dp(22), dp(22));
        }
        return b;
    }

    private void symbol(Button b, Drawable d, int width, int height) {
        d.setBounds(0, 0, width, height);
        b.setCompoundDrawablesRelative(d, null, null, null);
        b.setCompoundDrawablePadding(dp(12));
        b.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        b.setPaddingRelative(dp(20), 0, dp(20), 0);
    }

    private void screen(String title, String sub) {
        cloudMode = false;
        nearby.stop();
        clearSuggestion();
        panel.removeAllViews();
        web.setVisibility(View.GONE);
        scroll.setVisibility(View.VISIBLE);
        scroll.scrollTo(0, 0);
        bars(BG, false);
        panel.addView(text("Prismix", 28, Color.WHITE, 6));
        panel.addView(text(title, 16, Color.parseColor("#e8e2da"), 4));
        if (sub != null) panel.addView(text(sub, 14, Color.parseColor("#9b948b"), 20));
    }

    private ProgressBar spinner() {
        ProgressBar p = new ProgressBar(this);
        p.setIndeterminateTintList(ColorStateList.valueOf(Color.parseColor("#ff9a3d")));
        return p;
    }

    private void scanButton() {
        Button b = button("Scan QR code", false, "qr");
        b.setOnClickListener(v -> startActivityForResult(new Intent(this, ScanActivity.class), 5));
        panel.addView(b);
    }

    @Override
    protected void onActivityResult(int code, int res, Intent data) {
        super.onActivityResult(code, res, data);
        if (code == 5 && res == RESULT_OK && data != null) open(data);
    }

    /** Songs saved on the phone can be played without any host. */
    private void offlineButton() {
        int n = Offline.list(getApplicationContext()).length();
        if (n == 0) return;
        Button b = button("Play saved songs (" + n + ")", false, "play");
        b.setOnClickListener(v -> goOffline());
        panel.addView(b);
    }

    private void goOffline() {
        prefs.edit().putString("mode", "offline").apply();
        cloudMode = false;
        nearby.stop();
        clearSuggestion();
        stopSearch();
        ++gen;
        host = "";
        wantName = null;
        listing = false;
        connecting = true;
        web.setVisibility(View.INVISIBLE);
        web.loadUrl("https://" + Offline.HOST + "/remote");
    }

    // ── Band cloud ──

    private void cloudButton() {
        Cloud.Credential have = Cloud.load(prefs);
        Button b = button(have == null ? "Band cloud" : have.title(), false, "cloud");
        Bitmap logo = have == null ? null : logoOf(have);
        if (logo != null) { // the band's own logo instead of the plain cloud
            int h = dp(26);
            int w = Math.min(dp(64), Math.max(h, h * logo.getWidth() / Math.max(1, logo.getHeight())));
            symbol(b, new BitmapDrawable(getResources(), logo), w, h);
        }
        b.setOnClickListener(v -> showCloud(null));
        panel.addView(b);
    }

    /** Sign in to the private cloud with an invite link (it carries the address and the token); once signed in, open the player. */
    private void showCloud(String problem) {
        stopSearch();
        ++gen;
        connecting = false;
        host = "";
        listing = false;
        final Cloud.Credential have = Cloud.load(prefs);
        screen(have == null ? "Band cloud" : have.title(), have == null ? "Type the code you were given, or paste the invite link." : "Signed in to " + have.host());
        if (have != null) addLogo(have);
        final TextView err = text(problem == null ? "" : problem, 14, Color.parseColor("#ff6b5b"), 8);
        if (have != null) {
            Button open = button("Open " + have.title(), true, "play");
            open.setOnClickListener(v -> openCloud(have));
            panel.addView(open);
            Button invite = button("Invite someone", false, "users");
            invite.setOnClickListener(v -> inviteToCloud(have, err, invite, false));
            panel.addView(invite);
            Button code = button("Make a code", false, "keyboard");
            code.setOnClickListener(v -> inviteToCloud(have, err, code, true));
            panel.addView(code);
            Button out = button("Sign out", false, "logout");
            out.setOnClickListener(v -> signOutCloud());
            panel.addView(out);
        }
        final EditText link = field("Code or invite link");
        final Button in = button(have == null ? "Sign in" : "Sign in with another invite", have == null, "login");
        in.setOnClickListener(v -> {
            in.setEnabled(false);
            err.setText("");
            signInCloud(link.getText().toString(), "", err, in);
        });
        link.setOnEditorActionListener((v, a, ev) -> { in.performClick(); return true; });
        panel.addView(link, fieldParams());
        panel.addView(in);
        panel.addView(err);
        Button lan = button("LAN connections", false, "wifi");
        lan.setOnClickListener(v -> discover());
        panel.addView(lan);
    }

    /** The band's logo from the page's own files, or null when it has none. */
    private Bitmap logoOf(Cloud.Credential c) {
        if (c.logo().isEmpty()) return null;
        try (InputStream in = getAssets().open("web/" + c.logo())) {
            return BitmapFactory.decodeStream(in);
        } catch (java.io.IOException | RuntimeException e) { return null; }
    }

    /** The logo under the app name. */
    private void addLogo(Cloud.Credential c) {
        Bitmap bmp = logoOf(c);
        if (bmp == null) return;
        ImageView img = new ImageView(this);
        img.setImageBitmap(bmp);
        img.setAdjustViewBounds(true);
        img.setContentDescription(c.title());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(84));
        lp.bottomMargin = dp(10);
        panel.addView(img, Math.min(1, panel.getChildCount()), lp);
    }

    // ── a LAN host turned up while in the cloud ──

    private static final int HOST_NOTE = 7;

    private void onNearby(Host h) {
        if (!shouldWatchNearby() || declined.contains(h.id) || h.addr.equals(host)) return;
        if (!cloudMode && watchHost != null && !watchHost.equals(h.addr)) return;
        pending = h;
        if (resumed) suggest(h); else notifyHost(h);
    }

    /** A card over the player: join the host, or stay in the cloud. */
    private void suggest(final Host h) {
        if (suggestion != null) cards.removeView(suggestion);
        Button no = button("Not now", false, "x"), yes = button("Connect", true, "login");
        no.setOnClickListener(v -> { declined.add(h.id); clearSuggestion(); });
        yes.setOnClickListener(v -> { clearSuggestion(); go(h.addr); });
        suggestion = card(h.name + " is on this Wi-Fi", "Join it to play live with the band, in sync with the computer.", no, yes);
    }

    /** A newer APK is downloaded: offer to install it (once per version per run; Later keeps playing undisturbed). It stacks with a host's card. */
    void updateReady(final String version) {
        ui.post(() -> {
            if (updateCard != null || updateDeclined.contains(version) || isFinishing()) return;
            Button no = button("Later", false, "x"), yes = button("Install", true, "download");
            no.setOnClickListener(v -> { updateDeclined.add(version); clearUpdate(); });
            yes.setOnClickListener(v -> { clearUpdate(); Updater.install(this); });
            updateCard = card("Prismix " + version + " is ready", "Install it now. The app closes for a moment and the update keeps your songs and settings.", no, yes);
        });
    }

    /** Slides an offer in at the bottom of the screen, above any other one. */
    private View card(String title, String sub, Button no, Button yes) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(20), dp(18), dp(20), dp(14));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#1d1b19"));
        bg.setStroke(dp(1), Color.parseColor("#3a3632"));
        bg.setCornerRadius(dp(22));
        card.setBackground(bg);
        card.setElevation(dp(12));
        card.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        TextView t = text(title, 17, Color.WHITE, 4), s = text(sub, 14, Color.parseColor("#9b948b"), 12);
        t.setGravity(Gravity.START);
        s.setGravity(Gravity.START);
        card.addView(t);
        card.addView(s);
        LinearLayout row = new LinearLayout(this);
        for (Button b : new Button[] { no, yes }) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(48), 1);
            lp.leftMargin = b == yes ? dp(10) : 0;
            b.setLayoutParams(lp);
            row.addView(b);
        }
        card.addView(row);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(10);
        cards.addView(card, 0, lp);
        card.setTranslationY(dp(220));
        card.animate().translationY(0).setDuration(240).start();
        return card;
    }

    private void clearUpdate() {
        if (updateCard != null) { cards.removeView(updateCard); updateCard = null; }
    }

    /** Asked for from the page's version label: look now, even if it was put off or looked for a moment ago. */
    void checkUpdate() {
        updateDeclined.clear();
        Updater.check(this, true);
    }

    private String appVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
    }

    static void toast(final Context ctx, final String msg) {
        new Handler(Looper.getMainLooper()).post(() -> android.widget.Toast.makeText(ctx.getApplicationContext(), msg, android.widget.Toast.LENGTH_LONG).show());
    }

    private void clearSuggestion() {
        pending = null;
        if (suggestion != null) { cards.removeView(suggestion); suggestion = null; }
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(HOST_NOTE);
    }

    /** With the app in the background the offer is a notification whose button joins the host. */
    private void notifyHost(Host h) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (!nm.areNotificationsEnabled()) return;
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(HOSTS_CHANNEL, "Hosts on your network", NotificationManager.IMPORTANCE_DEFAULT));
        Intent join = new Intent(this, Main.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(JOIN, h.addr);
        PendingIntent pi = PendingIntent.getActivity(this, HOST_NOTE, join, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder n = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, HOSTS_CHANNEL) : new Notification.Builder(this);
        n.setSmallIcon(android.R.drawable.ic_menu_share)
                .setContentTitle(h.name + " is on this Wi-Fi")
                .setContentText("Join it to play live with the band.")
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_RECOMMENDATION)
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, android.R.drawable.ic_menu_share), "Connect", pi).build());
        if (Build.VERSION.SDK_INT >= 26) n.setTimeoutAfter(15 * 60 * 1000L);
        nm.notify(HOST_NOTE, n.build());
    }

    private EditText field(String hint) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setTextColor(Color.WHITE);
        e.setHintTextColor(Color.GRAY);
        e.setSingleLine(true);
        e.setImeOptions(EditorInfo.IME_ACTION_GO);
        e.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        return e;
    }

    private LinearLayout.LayoutParams fieldParams() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(16);
        return lp;
    }

    /** True when pasted text is a band cloud invite link or 8-character join code, not a local rehearsal host. */
    private static boolean isCloudInput(String raw) {
        if (raw == null) return false;
        String s = raw.trim();
        if (Cloud.code(s) != null) return true;
        try { Cloud.parse(s, ""); return true; } catch (Cloud.Failure ignored) { return false; }
    }

    private void signInCloud(final String text, final String address, final TextView err, final Button in) {
        String trimmed = text == null ? "" : text.trim();
        if (!trimmed.isEmpty() && (address == null || address.trim().isEmpty()) && !isCloudInput(trimmed)
                && !trimmed.contains("/join") && !trimmed.contains("?t=") && !trimmed.contains("&t=")
                && (trimmed.contains("://") || trimmed.contains(".") || trimmed.contains(":"))) {
            connect(trimmed);
            return;
        }
        final int g;
        if (err == null) { // a tapped link: say so at once instead of leaving the old screen up while the cloud is asked
            stopSearch();
            g = ++gen;
            connecting = false;
            screen("Signing in…", "Checking your invite");
            panel.addView(spinner());
        } else g = gen;
        whenNet(() -> new Thread(() -> {
            String bad = null;
            Cloud.Credential c = null;
            try {
                String typed = Cloud.code(text);
                if (typed != null) { // a join code: the host is the signed-in cloud, else the known band's
                    Cloud.Credential have = Cloud.load(prefs);
                    c = Cloud.redeem(have != null ? have.origin : "https://" + Cloud.DEFAULT_HOST, typed);
                } else c = Cloud.parse(text, address);
                Cloud.verifyMember(c);
            } catch (Cloud.Failure f) {
                bad = f.getMessage();
            } catch (RuntimeException e) {
                bad = "Could not sign in"; // never leave the screen waiting on a dead thread
            }
            final Cloud.Credential ok = bad == null ? c : null;
            final String why = bad;
            ui.post(() -> {
                if (err == null && g != gen) return; // the user went elsewhere meanwhile
                if (ok == null) {
                    if (err == null) showCloud(why); else { err.setText(why); in.setEnabled(true); }
                    return;
                }
                Cloud.save(prefs, ok); // only the member credential is kept
                openCloud(ok);
            });
        }, "cloud-login").start());
    }

    /** The cloud did not answer: its own screen, unless it was opened by itself at start, then the main menu. */
    private void cloudDown() {
        if (resuming) { resuming = false; discover(); return; }
        showCloud("The cloud is not answering");
    }

    /** The player page is the app's own; its data comes from the cloud through CloudApi. */
    private void openCloud(final Cloud.Credential c) {
        prefs.edit().putString("mode", "cloud").apply();
        stopSearch();
        final int g = ++gen;
        screen("Opening " + c.title() + "…", c.host());
        addLogo(c);
        panel.addView(spinner());
        cloudMode = true;
        host = "";
        listing = false;
        connecting = true;
        web.setVisibility(View.INVISIBLE);
        whenNet(() -> {
            if (g != gen) return;
            web.stopLoading();
            web.loadUrl("https://" + CloudApi.HOST + "/remote");
            ui.postDelayed(() -> { if (g == gen && connecting) { connecting = false; cloudDown(); } }, 20000);
        });
    }

    /** Makes a member link on the cloud and opens the share sheet with it; the link can play and publish, so it is sent on purpose. */
    private void inviteToCloud(final Cloud.Credential c, final TextView err, final Button btn, final boolean asCode) {
        btn.setEnabled(false);
        err.setText("");
        whenNet(() -> new Thread(() -> {
            String link = null, bad = null;
            try {
                link = asCode ? Cloud.inviteCode(c, "") : Cloud.invite(c, "");
            } catch (Cloud.Failure f) {
                bad = f.getMessage();
            } catch (RuntimeException e) {
                bad = "Could not make an invite";
            }
            final String ok = link, why = bad;
            ui.post(() -> {
                btn.setEnabled(true);
                if (ok == null) { err.setText(why); return; }
                String message = asCode ? "Prismix band cloud: sign in with the code " + ok + " (works once, for a week)" : ok;
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message);
                try { startActivity(Intent.createChooser(send, "Send the invite")); } catch (RuntimeException e) { err.setText("Nothing to share with"); }
            });
        }, "cloud-invite").start());
    }

    private void signOutCloud() {
        Cloud.clear(prefs);
        android.webkit.CookieManager.getInstance().removeAllCookies(null);
        android.webkit.WebStorage.getInstance().deleteAllData();
        web.clearCache(true);
        showCloud(null);
    }

    private void showSearching() {
        screen(wantName != null ? "Looking for " + wantName + "…" : "Looking for your band's host…",
                "Open Prismix on the computer and share to the network.");
        panel.addView(spinner());
        scanButton();
        offlineButton();
        cloudButton();
    }

    private void showList() {
        screen("Pick a host", found.size() + " computers are sharing on this network.");
        final JSONObject hist = history();
        java.util.List<Host> hosts = new java.util.ArrayList<>(found.values());
        Collections.sort(hosts, (a, b) -> Long.compare(hist.optJSONObject(b.id) == null ? 0 : hist.optJSONObject(b.id).optLong("last"),
                hist.optJSONObject(a.id) == null ? 0 : hist.optJSONObject(a.id).optLong("last")));
        boolean first = true;
        for (final Host h : hosts) {
            JSONObject past = hist.optJSONObject(h.id);
            String note = past == null ? "New" : "Connected before · " + DateUtils.getRelativeTimeSpanString(past.optLong("last"),
                    System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS);
            Button b = button(h.name + "\n" + h.addr + " · " + note, first && past != null, "computer");
            b.getLayoutParams().height = dp(72);
            b.setOnClickListener(v -> go(h.addr));
            panel.addView(b);
            first = false;
        }
        Button again = button("Search again", false, "refresh");
        again.setOnClickListener(v -> discover());
        panel.addView(again);
        scanButton();
        offlineButton();
        cloudButton();
        manualEntry();
    }

    private void showNone() {
        showNone(wantName != null ? "Could not find " + wantName : "No host found",
                "Phone and computer must be on the same Wi-Fi, and the host must be sharing. "
                + "A VPN that blocks everything outside its tunnel has to allow the local network.");
    }

    private void showNone(String what, String why) {
        screen(what, why);
        Button retry = button("Search again", true, "refresh");
        retry.setOnClickListener(v -> discover());
        panel.addView(retry);
        scanButton();
        offlineButton();
        cloudButton();
        manualEntry();
        if (shouldWatchNearby()) nearby.watch();
    }

    /** A host typed by name (prismix.local, or any domain that points at it) or by address. */
    private void manualEntry() {
        final EditText in = new EditText(this);
        in.setHint("Name or address, e.g. prismix.local");
        in.setTextColor(Color.WHITE);
        in.setHintTextColor(Color.GRAY);
        in.setSingleLine(true);
        in.setImeOptions(EditorInfo.IME_ACTION_GO);
        in.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        in.setText(prefs.getString("typed", prefs.getString("host", "")));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(24);
        panel.addView(in, lp);
        Button go = button("Connect", false, "login");
        go.setOnClickListener(v -> connect(in.getText().toString()));
        in.setOnEditorActionListener((v, a, ev) -> { connect(in.getText().toString()); return true; });
        panel.addView(go);
    }

    private void showConnecting(String name) {
        screen("Connecting to " + name + "…", "Opening the band page on your local network.");
        panel.addView(spinner());
        Button other = button("Pick another host", false, "list");
        other.setOnClickListener(v -> discover());
        panel.addView(other);
    }

    private static boolean isAddress(String a) {
        return a.matches("\\d{1,3}(\\.\\d{1,3}){3}");
    }

    /** An address, or a name that is looked up on the local network first. */
    private void connect(String raw) {
        if (isCloudInput(raw)) { signInCloud(raw, "", null, null); return; }
        String a = raw.trim().replaceFirst("^[a-zA-Z]+://", "");
        a = a.replaceFirst("[/?#].*$", "").replaceFirst(":\\d+$", "").toLowerCase();
        if (a.isEmpty()) return;
        if (!isAddress(a)) prefs.edit().putString("typed", a).apply();
        if (isAddress(a)) go(a); else resolveName(a);
    }

    /** Name -> address through the Wi-Fi network (DNS, or mDNS where the system does it), else by asking the hosts. */
    private void resolveName(final String name) {
        stopSearch();
        final int g = ++gen;
        showConnecting(name);
        whenNet(() -> new Thread(() -> {
            String ip = null;
            try {
                InetAddress[] all = wifi != null ? wifi.getAllByName(name) : InetAddress.getAllByName(name);
                for (InetAddress a : all) if (a instanceof Inet4Address) { ip = a.getHostAddress(); break; }
            } catch (Exception e) { /* mDNS names often do not resolve here: ask the hosts instead */ }
            final String found4 = ip;
            ui.post(() -> {
                if (g != gen) return;
                if (found4 != null) go(found4); else discover(name);
            });
        }, "resolve").start());
    }

    /** Opens the host's page. Progress stays on screen until the page really appears, so there is no black gap. */
    private void go(final String a) {
        if (!isLocal(a)) { stopSearch(); ++gen; connecting = false; showNone("Not on your local network", a + " is not a local address, so the app will not connect to it."); return; }
        stopSearch();
        final int g = ++gen;
        host = a;
        wantName = null;
        listing = false;
        connecting = true;
        showConnecting(found.containsKey(a) ? found.get(a).name : a);
        web.setVisibility(View.INVISIBLE);
        whenNet(() -> new Thread(() -> {
            Host h = null;
            for (int i = 0; i < 3 && h == null; i++) h = hello(a);
            final Host seen = h;
            ui.post(() -> {
                if (g != gen) return;
                if (seen == null) {
                    connecting = false;
                    host = "";
                    prefs.edit().putBoolean("hostFailed", true).apply();
                    watchHost = a;
                    discover();
                    return;
                } // not there (any more): look again
                watchHost = null;
                SharedPreferences.Editor ed = prefs.edit().putString("host", a).putString("name", seen.name).putString("mode", "host").putBoolean("hostFailed", false);
                try {
                    JSONObject hist = history();
                    hist.put(seen.id, new JSONObject().put("name", seen.name).put("addr", a).put("last", System.currentTimeMillis()));
                    ed.putString("history", hist.toString());
                } catch (JSONException e) { /* history is a nicety */ }
                ed.apply();
                if (Updater.isNewer(seen.version, appVersion())) Updater.check(this, false, true);
                web.loadUrl("https://" + a + ":" + PORT + "/remote");
                ui.postDelayed(() -> {
                    if (g == gen && connecting) {
                        connecting = false;
                        host = "";
                        prefs.edit().putBoolean("hostFailed", true).apply();
                        watchHost = a;
                        discover();
                    }
                }, 15000);
            });
        }, "hello").start());
    }

    private void reveal() {
        if (!connecting) return;
        connecting = false;
        resuming = false;
        scroll.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        Updater.check(this);
        if (shouldWatchNearby()) nearby.watch();
    }

    @Override
    public void onBackPressed() {
        if (web.getVisibility() != View.VISIBLE) { super.onBackPressed(); return; }
        // the page closes its own sheet or settings first; with nothing open, back sends the app to the background
        // (the connection screen is reached from Controls > Connection, never by accident)
        web.evaluateJavascript("window.__back&&window.__back()", v -> { if (!"true".equals(v)) moveTaskToBack(true); });
    }
}
