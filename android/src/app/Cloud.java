package app.prismix.band;

import android.content.SharedPreferences;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The private band cloud: a member signs in with an invite link or token and only that credential is kept. */
final class Cloud {
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{16,128}");
    /** The cloud a typed join code goes to when the phone is not signed in to one yet. */
    static final String DEFAULT_HOST = "band.deltaclans.win";
    private static final Pattern CODE = Pattern.compile("[A-HJKMNP-Z2-9]{8}"); // no 0/O, 1/I/L, like the server's
    private static final Pattern QUERY_T = Pattern.compile("(?:^|[?&])t=([^&#]*)");

    /** A failure whose message is safe to show to the user. */
    static final class Failure extends Exception {
        Failure(String message) { super(message); }
    }

    /** What the user gave us, split into the server's origin and the member token. */
    static final class Credential {
        final String origin, token;
        Credential(String origin, String token) { this.origin = origin; this.token = token; }
        String host() { return URI.create(origin).getHost(); }
        /** The band's name for a cloud we know ("TigerKiss"), else null. Keyed by address, like BANDS on the server. */
        String band() { return "band.deltaclans.win".equals(host()) ? "TigerKiss" : null; }
        /** How the cloud is titled everywhere: "TigerKiss cloud", or "Band cloud" for one we do not know. */
        String title() { return band() == null ? "Band cloud" : band() + " cloud"; }
        /** The logo file shipped with the page, or "". */
        String logo() { return band() == null ? "" : "tigerkiss.png"; }
        /** The page that turns the token into the session cookie and redirects to the player. */
        String joinUrl() { return origin + "/join?t=" + token; }
    }

    private Cloud() { }

    /** Invite link (address inside) or a bare token plus a typed address. */
    static Credential parse(String text, String address) throws Failure {
        text = text == null ? "" : text.trim();
        address = address == null ? "" : address.trim();
        String token = text;
        String base = address;
        if (text.contains("://")) {
            URI u = uri(text);
            Matcher m = u.getRawQuery() == null ? null : QUERY_T.matcher(u.getRawQuery());
            token = m != null && m.find() ? m.group(1) : "";
            if (base.isEmpty() && u.getScheme() != null && u.getRawAuthority() != null) base = u.getScheme() + "://" + u.getRawAuthority();
        }
        if (base.isEmpty()) throw new Failure("Paste the whole invite link");
        if (!base.contains("://")) base = "https://" + base;
        URI u = uri(base);
        String host = u.getHost();
        boolean local = "localhost".equals(host);
        if (host == null || host.isEmpty() || !("https".equals(u.getScheme()) || ("http".equals(u.getScheme()) && local))) {
            throw new Failure("The cloud address must be https");
        }
        if (!TOKEN.matcher(token).matches()) throw new Failure("That token does not look right");
        return new Credential(u.getScheme() + "://" + u.getRawAuthority(), token);
    }

    /** A typed join code (K7M2-QX9P in any case, with spaces or dashes) as K7M2QX9P; null when the text is a link or cannot be one. */
    static String code(String text) {
        if (text == null || text.contains("/") || text.contains(".")) return null;
        String c = text.replaceAll("[\\s-]+", "").toUpperCase(java.util.Locale.ROOT);
        return CODE.matcher(c).matches() ? c : null;
    }

    /** Trades a join code for a member credential: the typed-in way to sign in. The code works once. */
    static Credential redeem(String origin, String code) throws Failure {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(origin + "/api/v1/redeem").openConnection();
            h.setRequestMethod("POST");
            h.setRequestProperty("Content-Type", "application/json");
            h.setConnectTimeout(8000);
            h.setReadTimeout(15000);
            h.setDoOutput(true);
            try (OutputStream o = h.getOutputStream()) { o.write(new org.json.JSONObject().put("code", code).toString().getBytes(StandardCharsets.UTF_8)); }
            int status = h.getResponseCode();
            if (status == 429) throw new Failure("Too many tries, wait a few minutes");
            if (status == 401) throw new Failure("That code is wrong, already used, or expired. Ask for a new one");
            if (status == 400 || status == 404 || status == 405) throw new Failure("This cloud does not take codes yet. Use the invite link");
            if (status != 200) throw new Failure("The cloud answered " + status);
            try (InputStream in = h.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
                byte[] buf = new byte[1024];
                for (int n; (n = in.read(buf)) > 0 && out.size() < 8192; ) out.write(buf, 0, n);
                String token = new org.json.JSONObject(out.toString("UTF-8")).getString("token");
                if (!TOKEN.matcher(token).matches()) throw new Failure("The cloud sent something unexpected");
                return new Credential(origin, token);
            }
        } catch (java.io.IOException e) {
            throw new Failure("The cloud is not answering");
        } catch (org.json.JSONException e) {
            throw new Failure("The cloud sent something unexpected");
        } finally {
            if (h != null) h.disconnect();
        }
    }

    /** Asks the cloud for a one-time join code (8 characters, valid a week) to tell somebody; any signed-in member may. */
    static String inviteCode(Credential c, String label) throws Failure {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(c.origin + "/api/v1/members").openConnection();
            h.setRequestMethod("POST");
            h.setRequestProperty("Authorization", "Bearer " + c.token);
            h.setRequestProperty("Content-Type", "application/json");
            h.setConnectTimeout(8000);
            h.setReadTimeout(15000);
            h.setDoOutput(true);
            String body = new org.json.JSONObject().put("label", label == null ? "" : label).put("kind", "code").toString();
            try (OutputStream o = h.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
            int status = h.getResponseCode();
            if (status == 429) throw new Failure("Too many invites, try again later");
            if (status != 200) throw new Failure("This cloud cannot issue codes yet");
            try (InputStream in = h.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
                byte[] buf = new byte[1024];
                for (int n; (n = in.read(buf)) > 0 && out.size() < 8192; ) out.write(buf, 0, n);
                return new org.json.JSONObject(out.toString("UTF-8")).getString("code"); // an older cloud ignores the kind and sends no code
            }
        } catch (java.io.IOException e) {
            throw new Failure("The cloud is not answering");
        } catch (org.json.JSONException e) {
            throw new Failure("This cloud cannot issue codes yet");
        } finally {
            if (h != null) h.disconnect();
        }
    }

    private static URI uri(String s) throws Failure {
        try { return new URI(s); } catch (java.net.URISyntaxException e) { throw new Failure("That address does not look right"); }
    }

    /**
     * Checks the token with the server. The index proves the token is valid; /join then tells a member (200) from the admin
     * token (403), which must never live on a phone. /join writes nothing, unlike the commit probe this replaces: members may
     * commit now, so that probe no longer told the two apart and turned every invite away as "the admin token".
     */
    static void verifyMember(Credential c) throws Failure {
        int index = status(c, "GET", "/api/v1/index.json", null);
        if (index == 401) throw new Failure("The cloud refused this token");
        if (index == 429) throw new Failure("Too many failed attempts, try again in a few minutes");
        if (index != 200) throw new Failure("The cloud answered " + index);
        int role = status(c, "GET", "/join?t=" + c.token, null);
        if (role == 200) return;
        if (role == 403) throw new Failure("That is the admin token. Use a member invite on the phone");
        if (role == 401) throw new Failure("The cloud refused this token");
        if (role == 429) throw new Failure("Too many failed attempts, try again in a few minutes");
        throw new Failure("The cloud answered " + role);
    }

    private static int status(Credential c, String method, String path, String body) throws Failure {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(c.origin + path).openConnection(); // the system's own certificate checks: this is a public host
            h.setRequestMethod(method);
            h.setRequestProperty("Authorization", "Bearer " + c.token);
            h.setConnectTimeout(8000);
            h.setReadTimeout(15000);
            if (body != null) {
                h.setRequestProperty("Content-Type", "application/json");
                h.setDoOutput(true);
                try (OutputStream o = h.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
            }
            int code = h.getResponseCode();
            InputStream in = code >= 400 ? h.getErrorStream() : h.getInputStream();
            if (in != null) in.close();
            return code;
        } catch (java.io.IOException e) {
            throw new Failure("The cloud is not answering");
        } finally {
            if (h != null) h.disconnect();
        }
    }

    /** Asks the cloud for a fresh member link to hand to somebody else; any signed-in member may. */
    static String invite(Credential c, String label) throws Failure {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(c.origin + "/api/v1/members").openConnection();
            h.setRequestMethod("POST");
            h.setRequestProperty("Authorization", "Bearer " + c.token);
            h.setRequestProperty("Content-Type", "application/json");
            h.setConnectTimeout(8000);
            h.setReadTimeout(15000);
            h.setDoOutput(true);
            String body = new org.json.JSONObject().put("label", label == null ? "" : label).toString();
            try (OutputStream o = h.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
            int code = h.getResponseCode();
            if (code == 429) throw new Failure("Too many invites, try again later");
            if (code == 400 || code == 404 || code == 405) throw new Failure("This cloud cannot issue invites yet");
            if (code != 200) throw new Failure("The cloud answered " + code);
            try (InputStream in = h.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
                byte[] buf = new byte[1024];
                for (int n; (n = in.read(buf)) > 0 && out.size() < 8192; ) out.write(buf, 0, n);
                return new org.json.JSONObject(out.toString("UTF-8")).getString("link");
            }
        } catch (java.io.IOException e) {
            throw new Failure("The cloud is not answering");
        } catch (org.json.JSONException e) {
            throw new Failure("The cloud sent something unexpected");
        } finally {
            if (h != null) h.disconnect();
        }
    }

    /** Replaces the cloud's playlists when nobody changed them since `rev`. The HTTP status, or 0 when the cloud is not answering. */
    static int putPlaylists(Credential c, String json, String rev) {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(c.origin + "/api/v1/playlists.json").openConnection();
            h.setRequestMethod("PUT");
            h.setRequestProperty("Authorization", "Bearer " + c.token);
            if (rev != null && rev.matches("[A-Za-z0-9._-]{1,64}")) h.setRequestProperty("If-Match", "\"" + rev + "\"");
            h.setRequestProperty("Content-Type", "application/json");
            h.setConnectTimeout(8000);
            h.setReadTimeout(15000);
            h.setDoOutput(true);
            try (OutputStream o = h.getOutputStream()) { o.write(json.getBytes(StandardCharsets.UTF_8)); }
            int code = h.getResponseCode();
            InputStream in = code >= 400 ? h.getErrorStream() : h.getInputStream();
            if (in != null) in.close();
            return code;
        } catch (java.io.IOException e) {
            return 0;
        } finally {
            if (h != null) h.disconnect();
        }
    }

    // ── what is kept ──

    static Credential load(SharedPreferences p) {
        String o = p.getString("cloudOrigin", ""), t = p.getString("cloudToken", "");
        return o.isEmpty() || t.isEmpty() ? null : new Credential(o, t);
    }

    static void save(SharedPreferences p, Credential c) {
        p.edit().putString("cloudOrigin", c.origin).putString("cloudToken", c.token).apply();
    }

    static void clear(SharedPreferences p) {
        p.edit().remove("cloudOrigin").remove("cloudToken").apply();
    }
}
