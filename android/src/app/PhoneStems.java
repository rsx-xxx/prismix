package app.prismix.band;

import android.content.Context;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * "Hear here" while joined to a host: the page asks for the song's stems under /phone/stems/, and they come from the copy kept on this
 * phone or from the band cloud when either has the same split. 404 sends the page to the host, as before. Stems only, and read-only.
 */
final class PhoneStems {
    static final String PREFIX = "/phone/stems/";
    private static final Pattern PATH = Pattern.compile("^/phone/stems/([A-Za-z0-9_-]{11})/([A-Za-z0-9_-]{1,40})/([A-Za-z0-9_-]{1,40}\\.(?:json|m4a|flac))$");

    private PhoneStems() { }

    static WebResourceResponse serve(Context ctx, Cloud.Credential c, String path) {
        Matcher m = PATH.matcher(path);
        if (!m.matches()) return CloudApi.status(404);
        String id = m.group(1), model = m.group(2), file = m.group(3);
        try {
            if (new File(Offline.root(ctx), id + "/api/library/" + id + "/" + model).isFile())
                return Offline.serve(ctx, file.equals("meta.json") ? "/api/library/" + id + "/" + model : "/media/" + id + "/" + model + "/" + file);
            if (c == null) return CloudApi.status(404);
            if (!file.equals("meta.json")) return CloudApi.serve(ctx, c, "/media/" + id + "/" + model + "/" + file);
            File dir = new File(CloudApi.cacheRoot(ctx), id + "/" + model), kept = new File(dir, "meta.json");
            if (complete(dir, kept)) return CloudApi.json(new String(Offline.read(kept), StandardCharsets.UTF_8)); // all on the phone: no need to ask
            String meta = CloudApi.meta(c, id, model, true);
            if (dir.isDirectory() || dir.mkdirs()) Offline.write(kept, meta.getBytes(StandardCharsets.UTF_8));
            return CloudApi.json(meta);
        } catch (Exception e) {
            return CloudApi.status(404); // not in the cloud, or no internet on this Wi-Fi
        }
    }

    private static boolean complete(File dir, File meta) {
        try {
            JSONArray stems = new JSONObject(new String(Offline.read(meta), StandardCharsets.UTF_8)).getJSONArray("stems");
            for (int i = 0; i < stems.length(); i++) if (!new File(dir, stems.getJSONObject(i).getString("file")).isFile()) return false;
            return stems.length() > 0;
        } catch (Exception e) { return false; }
    }
}
