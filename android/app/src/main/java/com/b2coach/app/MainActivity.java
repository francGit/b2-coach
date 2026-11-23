package com.b2coach.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CloudFilePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
