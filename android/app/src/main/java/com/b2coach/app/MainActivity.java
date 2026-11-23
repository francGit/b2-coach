package com.b2coach.app;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CloudFilePlugin.class);
        super.onCreate(savedInstanceState);
        // archivos de la app con aislamiento entre orígenes (para que la voz Kokoro use varios núcleos)
        // y el tipo correcto para .wasm (compila más rápido)
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse r = super.shouldInterceptRequest(view, request);
                if (r == null) return null;
                Map<String, String> h = new HashMap<>();
                if (r.getResponseHeaders() != null) h.putAll(r.getResponseHeaders());
                h.put("Cross-Origin-Opener-Policy", "same-origin");
                h.put("Cross-Origin-Embedder-Policy", "require-corp");
                r.setResponseHeaders(h);
                if (request.getUrl().getPath() != null && request.getUrl().getPath().endsWith(".wasm")) r.setMimeType("application/wasm");
                return r;
            }
        });
    }
}
