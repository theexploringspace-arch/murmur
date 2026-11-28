package com.princeisgenius.murmur;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Murmur (tools/android-prepare.mjs): draw behind the status and navigation bars on every
        // Android version, so they show Murmur's own background in both themes. The page keeps its
        // content clear of them with env(safe-area-inset-*); the icons follow the theme (platform.js).
        EdgeToEdge.enable(this);
    }
}
