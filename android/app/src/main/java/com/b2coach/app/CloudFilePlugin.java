package com.b2coach.app;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

// Un solo archivo elegido por el usuario (el progreso.json de Drive), con permiso persistente solo sobre él
// (Storage Access Framework): la app no ve nada más de tu Drive.
@CapacitorPlugin(name = "CloudFile")
public class CloudFilePlugin extends Plugin {
    private static final int RW = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

    @PluginMethod
    public void pick(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        i.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/json", "text/plain", "application/octet-stream" });
        i.addFlags(RW | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, i, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (data == null || data.getData() == null) { call.reject("cancelled"); return; }
        Uri uri = data.getData();
        try {
            getContext().getContentResolver().takePersistableUriPermission(uri, RW);
        } catch (SecurityException e) {
            call.reject("Ese archivo no permite guardar cambios. Elige el progreso.json de Drive.");
            return;
        }
        String name = "progreso.json";
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {}
        JSObject r = new JSObject();
        r.put("uri", uri.toString());
        r.put("name", name);
        call.resolve(r);
    }

    @PluginMethod
    public void read(PluginCall call) {
        String uri = call.getString("uri");
        getBridge().execute(() -> {
            try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(uri))) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                JSObject r = new JSObject();
                r.put("text", out.toString(StandardCharsets.UTF_8.name()));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "No se pudo leer el archivo." : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        String uri = call.getString("uri"), text = call.getString("text", "");
        getBridge().execute(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(Uri.parse(uri), "wt")) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "No se pudo escribir el archivo." : e.getMessage());
            }
        });
    }
}
