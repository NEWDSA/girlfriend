package com.dafeiyu.pet;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

/** 聊天链接的应用内浏览器：独立 WebView，不注册 WanwanNative JS 桥。 */
public class WebBrowserActivity extends Activity {
    public static final String EXTRA_URL = "url";
    public static final String EXTRA_TITLE = "title";

    private WebView webView;
    private TextView backBtn;
    private TextView forwardBtn;
    private ProgressBar progress;
    private TextView titleView;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final String initial = normalizeUrl(getIntent().getStringExtra(EXTRA_URL));
        if (initial == null) { finish(); return; }

        Window w = getWindow();
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        int ui = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ui |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        w.getDecorView().setSystemUiVisibility(ui);
        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(253, 248, 241));
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        root.addView(column, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        column.addView(buildToolbar());
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            // 透明导航栏下给网页主体让出底部区域；顶部已计入工具栏。
            int bottom = insets.getSystemWindowInsetBottom();
            column.setPadding(0, 0, 0, Math.max(0, bottom));
            return insets;
        });

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setProgress(0);
        progress.setVisibility(View.GONE);
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2));
        column.addView(progress, pp);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.WHITE);
        column.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setSupportZoom(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }
        webView.setWebViewClient(new BrowserClient());
        webView.setWebChromeClient(new ChromeClient());
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            // 下载交给系统浏览器/下载管理器，避免在应用内保存任意文件。
            if (url != null && url.startsWith("http")) launchExternal(url);
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(initial);
        }
        updateButtons();
        setContentView(root);
    }

    private View buildToolbar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(6), statusBarTop() + dp(6), dp(6), dp(6));
        bar.setBackgroundColor(Color.rgb(253, 248, 241));

        backBtn = toolButton("‹", "后退");
        backBtn.setTextSize(27);
        backBtn.setOnClickListener(v -> {
            if (webView != null && webView.canGoBack()) webView.goBack();
        });
        bar.addView(backBtn);

        forwardBtn = toolButton("›", "前进");
        forwardBtn.setTextSize(25);
        forwardBtn.setOnClickListener(v -> {
            if (webView != null && webView.canGoForward()) webView.goForward();
        });
        bar.addView(forwardBtn);

        TextView refreshBtn = toolButton("↻", "刷新");
        refreshBtn.setOnClickListener(v -> { if (webView != null) webView.reload(); });
        bar.addView(refreshBtn);

        titleView = new TextView(this);
        titleView.setSingleLine(true);
        titleView.setText(getIntent().getStringExtra(EXTRA_TITLE));
        titleView.setTextColor(Color.rgb(90, 63, 50));
        titleView.setTextSize(14);
        titleView.setPadding(dp(8), 0, dp(8), 0);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bar.addView(titleView, tp);

        TextView externalBtn = toolButton("↗", "用系统浏览器打开");
        externalBtn.setOnClickListener(v -> {
            if (webView != null && webView.getUrl() != null) launchExternal(webView.getUrl());
        });
        bar.addView(externalBtn);

        TextView closeBtn = toolButton("×", "关闭网页");
        closeBtn.setTextSize(25);
        closeBtn.setOnClickListener(v -> finish());
        bar.addView(closeBtn);
        return bar;
    }

    private TextView toolButton(String text, String desc) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setGravity(Gravity.CENTER);
        b.setTextColor(Color.rgb(122, 82, 64));
        b.setTextSize(20);
        b.setContentDescription(desc);
        b.setBackgroundColor(Color.TRANSPARENT);
        b.setClickable(true);
        b.setMinimumWidth(dp(40));
        b.setMinimumHeight(dp(40));
        b.setPadding(dp(6), 0, dp(6), 0);
        return b;
    }

    private void updateButtons() {
        if (backBtn != null) backBtn.setEnabled(webView != null && webView.canGoBack());
        if (forwardBtn != null) forwardBtn.setEnabled(webView != null && webView.canGoForward());
        if (titleView != null && webView != null && webView.getTitle() != null
                && webView.getTitle().length() > 0) {
            titleView.setText(webView.getTitle());
        }
        if (backBtn != null) backBtn.setAlpha(backBtn.isEnabled() ? 1f : .35f);
        if (forwardBtn != null) forwardBtn.setAlpha(forwardBtn.isEnabled() ? 1f : .35f);
    }

    private int statusBarTop() {
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : 0;
    }

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private static String normalizeUrl(String raw) {
        try {
            Uri u = Uri.parse(raw == null ? "" : raw.trim());
            String scheme = u.getScheme();
            if (scheme == null) return null;
            scheme = scheme.toLowerCase(java.util.Locale.ROOT);
            if ((scheme.equals("http") || scheme.equals("https")) && u.getHost() != null) {
                return u.toString();
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private boolean shouldKeepInternal(String url) {
        String normal = normalizeUrl(url);
        if (normal == null) return false;
        String host = Uri.parse(normal).getHost();
        return host != null;
    }

    private void launchExternal(String url) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "没有可以打开这个链接的应用", Toast.LENGTH_SHORT).show();
        } catch (Throwable ignored) {}
    }

    private class BrowserClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handleUrl(request.getUrl() == null ? null : request.getUrl().toString());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return handleUrl(url);
        }

        private boolean handleUrl(String url) {
            if (url == null) return false;
            if (shouldKeepInternal(url)) return false;
            // intent://、alipays://、bilibili:// 等交给对应 App；无法处理时不把错误页留在容器里。
            if (url.startsWith("intent:")) {
                try {
                    Intent intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
                    if (intent != null) {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                        return true;
                    }
                } catch (Exception ignored) {}
            }
            String lower = url.toLowerCase(java.util.Locale.ROOT);
            if (lower.startsWith("http:") || lower.startsWith("https:")
                    || lower.startsWith("about:") || lower.startsWith("data:")) {
                return false;
            }
            launchExternal(url);
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            updateButtons();
            // 页面加载完更新静态状态，主界面轮询就能拿到最新 URL
            WanwanNative.sBrowserUrl = url;
            if (view != null && view.getTitle() != null) WanwanNative.sBrowserTitle = view.getTitle();
        }
    }

    private class ChromeClient extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            if (progress == null) return;
            progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            progress.setProgress(newProgress);
        }

        @Override
        public void onReceivedTitle(WebView view, String title) {
            updateButtons();
            if (title != null) WanwanNative.sBrowserTitle = title;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 浏览器获得前台时，把当前 URL/标题写进静态字段，让主界面 AI 层能查到
        if (webView != null) {
            WanwanNative.sBrowserUrl = webView.getUrl();
            WanwanNative.sBrowserTitle = webView.getTitle();
        }
        // 网页窗口仍属于 App 前台，避免悬浮桌宠/后台媒体陪伴误判为已退到桌面。
        FloatingPetService.appForeground = true;
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayVisible(false);
    }

    @Override
    protected void onPause() {
        super.onPause();
        FloatingPetService.appForeground = false;
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        // 浏览器关闭时清空状态，主界面轮询会感知到
        WanwanNative.sBrowserUrl = null;
        WanwanNative.sBrowserTitle = null;
        if (webView != null) {
            try {
                ((ViewGroup) webView.getParent()).removeView(webView);
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.removeAllViews();
                webView.destroy();
            } catch (Throwable ignored) {}
            webView = null;
        }
        super.onDestroy();
    }
}
