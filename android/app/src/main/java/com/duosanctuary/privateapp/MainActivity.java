package com.duosanctuary.privateapp;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {
    private static final int MEDIA_PERMISSION_REQ_CODE = 4201;
    private static final int MAX_OTA_REDIRECTS = 6;
    private final AtomicBoolean otaInProgress = new AtomicBoolean(false);
    private File pendingOtaApkFile = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        View rootContent = findViewById(android.R.id.content);
        if (rootContent != null) {
            rootContent.setBackgroundColor(0xFF120F0E);
            ViewCompat.setOnApplyWindowInsetsListener(rootContent, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
                return WindowInsetsCompat.CONSUMED;
            });
        }

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            webView.addJavascriptInterface(new DuoNativeBridge(), "DuoNative");
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (pendingOtaApkFile != null && pendingOtaApkFile.exists()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                File apkToInstall = pendingOtaApkFile;
                pendingOtaApkFile = null;
                emitOtaProgress("installing", 100, "Đang mở trình cài đặt bản mới...");
                launchPackageInstaller(apkToInstall);
            }
        }
    }

    private void ensureMediaPermissions() {
        List<String> needed = new ArrayList<>();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO);
        }
        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(
                    this,
                    needed.toArray(new String[0]),
                    MEDIA_PERMISSION_REQ_CODE
            );
        }
    }

    private String sanitizeFileName(String rawName) {
        if (rawName == null || rawName.trim().isEmpty()) {
            return "duo-file-" + System.currentTimeMillis();
        }
        return rawName.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private void emitOtaProgress(String status, int progress, String message) {
        runOnUiThread(() -> {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView == null) {
                return;
            }
            try {
                JSONObject json = new JSONObject();
                json.put("status", status);
                json.put("progress", progress);
                json.put("message", message);
                String js = "window.__onDuoOtaProgress && window.__onDuoOtaProgress(" + json.toString() + ");";
                webView.evaluateJavascript(js, null);
            } catch (Exception ignored) {
                // Ignore JS dispatch errors if view is tearing down.
            }
        });
    }

    private HttpURLConnection openFollowingRedirects(String initialUrl) throws Exception {
        String currentUrl = initialUrl;
        for (int i = 0; i < MAX_OTA_REDIRECTS; i++) {
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "DuoSanctuary-OTA-Updater");
            conn.connect();

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new Exception("Redirect thiếu Location header");
                }
                URL nextUrl = new URL(url, location);
                currentUrl = nextUrl.toString();
                continue;
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new Exception("GitHub trả mã HTTP " + code);
            }
            return conn;
        }
        throw new Exception("Quá nhiều lần chuyển hướng khi tải bản cập nhật");
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >> 4) & 0x0f, 16));
            sb.append(Character.forDigit(b & 0x0f, 16));
        }
        return sb.toString();
    }

    private void launchPackageInstaller(File apkFile) {
        try {
            Uri contentUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    apkFile
            );
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            emitOtaProgress("error", 0, "Không mở được trình cài đặt: " + e.getMessage());
            runOnUiThread(() -> Toast.makeText(
                    MainActivity.this,
                    "Lỗi mở trình cài đặt: " + e.getMessage(),
                    Toast.LENGTH_LONG
            ).show());
        }
    }

    private void downloadAndInstallOta(String apkUrl, String expectedSha256) {
        if (apkUrl == null || !apkUrl.startsWith("https://")) {
            emitOtaProgress("error", 0, "Liên kết cập nhật không hợp lệ (bắt buộc HTTPS).");
            return;
        }
        if (!otaInProgress.compareAndSet(false, true)) {
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            File outFile = null;
            try {
                emitOtaProgress("downloading", 0, "Đang kết nối GitHub Releases...");
                conn = openFollowingRedirects(apkUrl);
                long totalBytes = conn.getContentLengthLong();

                File otaDir = new File(getCacheDir(), "ota");
                if (!otaDir.exists() && !otaDir.mkdirs()) {
                    throw new Exception("Không tạo được thư mục tạm OTA");
                }
                outFile = new File(otaDir, "DuoSanctuary-update.apk");
                if (outFile.exists() && !outFile.delete()) {
                    // Continue overwriting if delete returns false.
                }

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[16 * 1024];
                long downloaded = 0;
                int lastPct = -1;
                long lastEmitMs = 0;

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(outFile)) {
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        downloaded += read;

                        long now = System.currentTimeMillis();
                        int pct = totalBytes > 0 ? (int) Math.min(99, (downloaded * 100L) / totalBytes) : 50;
                        if (pct >= lastPct + 2 || now - lastEmitMs > 180) {
                            lastPct = pct;
                            lastEmitMs = now;
                            emitOtaProgress("downloading", pct, "Đang tải từ GitHub... " + pct + "%");
                        }
                    }
                    out.flush();
                }

                emitOtaProgress("verifying", 99, "Đang kiểm tra toàn vẹn SHA-256...");
                String actualSha256 = bytesToHex(digest.digest());
                String normalizedExpected = expectedSha256 == null ? "" : expectedSha256.trim().toLowerCase();
                if (!normalizedExpected.isEmpty() && !actualSha256.equals(normalizedExpected)) {
                    if (outFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        outFile.delete();
                    }
                    emitOtaProgress("error", 0, "Cảnh báo: SHA-256 bản tải không khớp! Đã hủy cài đặt.");
                    return;
                }

                File verifiedApk = outFile;
                runOnUiThread(() -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                            && !getPackageManager().canRequestPackageInstalls()) {
                        pendingOtaApkFile = verifiedApk;
                        emitOtaProgress(
                                "permission",
                                100,
                                "Hãy bật 'Cho phép từ nguồn này' để hoàn tất cập nhật."
                        );
                        Toast.makeText(
                                MainActivity.this,
                                "Bật 'Cho phép từ nguồn này' để cập nhật Duo Sanctuary",
                                Toast.LENGTH_LONG
                        ).show();
                        Intent permIntent = new Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getPackageName())
                        );
                        startActivity(permIntent);
                        return;
                    }
                    emitOtaProgress("installing", 100, "SHA-256 hợp lệ • Đang mở cài đặt...");
                    launchPackageInstaller(verifiedApk);
                });
            } catch (Exception e) {
                if (outFile != null && outFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                }
                emitOtaProgress("error", 0, "Lỗi cập nhật OTA: " + e.getMessage());
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
                otaInProgress.set(false);
            }
        }, "duo-ota-updater").start();
    }

    private class DuoNativeBridge {
        @JavascriptInterface
        public boolean isAndroidApp() {
            return true;
        }

        @JavascriptInterface
        public int getAppVersionCode() {
            try {
                PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    return (int) info.getLongVersionCode();
                }
                return info.versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        @JavascriptInterface
        public String getAppVersionName() {
            try {
                PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                return info.versionName != null ? info.versionName : "";
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean canInstallPackages() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                return true;
            }
            return getPackageManager().canRequestPackageInstalls();
        }

        @JavascriptInterface
        public void startOtaUpdate(String apkUrl, String expectedSha256) {
            downloadAndInstallOta(apkUrl, expectedSha256);
        }

        @JavascriptInterface
        public void requestMediaPermissions() {
            runOnUiThread(MainActivity.this::ensureMediaPermissions);
        }

        @JavascriptInterface
        public boolean saveToDownloads(String base64Data, String fileName, String mimeType) {
            if (base64Data == null || base64Data.isEmpty()) {
                return false;
            }
            String safeName = sanitizeFileName(fileName);
            String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                    ? "application/octet-stream"
                    : mimeType.trim();

            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                    values.put(
                            MediaStore.Downloads.RELATIVE_PATH,
                            Environment.DIRECTORY_DOWNLOADS + "/DuoSanctuary"
                    );
                    values.put(MediaStore.Downloads.IS_PENDING, 1);

                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        return false;
                    }
                    try (OutputStream os = resolver.openOutputStream(uri)) {
                        if (os == null) {
                            return false;
                        }
                        os.write(bytes);
                        os.flush();
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    resolver.update(uri, values, null, null);
                } else {
                    File dir = new File(
                            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                            "DuoSanctuary"
                    );
                    if (!dir.exists() && !dir.mkdirs()) {
                        return false;
                    }
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                }

                runOnUiThread(() -> Toast.makeText(
                        MainActivity.this,
                        "Đã lưu vào Downloads/DuoSanctuary/" + safeName,
                        Toast.LENGTH_SHORT
                ).show());
                return true;
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(
                        MainActivity.this,
                        "Không thể lưu tệp: " + e.getMessage(),
                        Toast.LENGTH_SHORT
                ).show());
                return false;
            }
        }
    }
}
