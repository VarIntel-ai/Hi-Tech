package ai.varintel.erp;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** The splash screen stays until the first screen has loaded, at most this long. */
    private static final long SPLASH_MAX_MS = 4000;

    private volatile boolean pageLoaded = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        long start = SystemClock.uptimeMillis();
        splash.setKeepOnScreenCondition(() -> !pageLoaded && SystemClock.uptimeMillis() - start < SPLASH_MAX_MS);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                pageLoaded = true;
            }
        });
    }
}
