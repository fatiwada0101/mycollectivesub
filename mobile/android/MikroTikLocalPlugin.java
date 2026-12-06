package ng.com.africannetwork.operator;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.DhcpInfo;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Native Android Capacitor Plugin for direct local Wi-Fi communication with MikroTik
 * routers over Binary API (8728 / 8729) AND REST API (443 / 80).
 *
 * Explicitly binds sockets and HTTP connections to the active Wi-Fi network (TRANSPORT_WIFI)
 * so onboarding works even when Mobile Data (4G/5G) is active for cloud registration while
 * the MikroTik Wi-Fi has no internet yet or sits behind a HotSpot captive portal.
 */
@CapacitorPlugin(name = "MikroTikLocal")
public class MikroTikLocalPlugin extends Plugin {

    private static final int[] DEFAULT_PORTS = new int[]{8728, 443, 80, 8729};

    /** Signals a RouterOS command-level error (!trap/!fatal) AFTER successful authentication. */
    private static final class RouterCommandException extends Exception {
        RouterCommandException(String message) {
            super(message);
        }
    }

    private static byte[] encodeLength(int len) {
        if (len < 0x80) return new byte[]{(byte) len};
        if (len < 0x4000) return new byte[]{(byte) ((len >> 8) | 0x80), (byte) (len & 0xff)};
        if (len < 0x200000) return new byte[]{(byte) ((len >> 16) | 0xc0), (byte) ((len >> 8) & 0xff), (byte) (len & 0xff)};
        if (len < 0x10000000) return new byte[]{(byte) ((len >> 24) | 0xe0), (byte) ((len >> 16) & 0xff), (byte) ((len >> 8) & 0xff), (byte) (len & 0xff)};
        return new byte[]{(byte) 0xf0, (byte) ((len >>> 24) & 0xff), (byte) ((len >>> 16) & 0xff), (byte) ((len >>> 8) & 0xff), (byte) (len & 0xff)};
    }

    private static int readByte(InputStream in) throws Exception {
        int b = in.read();
        if (b < 0) throw new Exception("Socket closed by router");
        return b;
    }

    private static int readLength(InputStream in) throws Exception {
        int b0 = readByte(in);
        if ((b0 & 0x80) == 0x00) return b0;
        if ((b0 & 0xc0) == 0x80) return ((b0 & 0x3f) << 8) | readByte(in);
        if ((b0 & 0xe0) == 0xc0) return ((b0 & 0x1f) << 16) | (readByte(in) << 8) | readByte(in);
        if ((b0 & 0xf0) == 0xe0) return ((b0 & 0x0f) << 24) | (readByte(in) << 16) | (readByte(in) << 8) | readByte(in);
        if (b0 == 0xf0) return (readByte(in) << 24) | (readByte(in) << 16) | (readByte(in) << 8) | readByte(in);
        throw new Exception("Invalid RouterOS API length prefix byte: 0x" + Integer.toHexString(b0));
    }

    private static void writeSentence(OutputStream out, List<String> words) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        for (String w : words) {
            byte[] wb = w.getBytes(StandardCharsets.UTF_8);
            buf.write(encodeLength(wb.length));
            buf.write(wb);
        }
        buf.write(0);
        out.write(buf.toByteArray());
        out.flush();
    }

    private static List<String> readSentence(InputStream in) throws Exception {
        List<String> words = new ArrayList<>();
        while (true) {
            int len = readLength(in);
            if (len == 0) break;
            byte[] data = new byte[len];
            int read = 0;
            while (read < len) {
                int r = in.read(data, read, len - read);
                if (r < 0) throw new Exception("Unexpected EOF reading RouterOS word");
                read += r;
            }
            words.add(new String(data, StandardCharsets.UTF_8));
        }
        return words;
    }

    private static JSArray runBinaryCommand(InputStream in, OutputStream out, List<String> words) throws Exception {
        writeSentence(out, words);
        JSArray rows = new JSArray();
        List<String> traps = new ArrayList<>();

        while (true) {
            List<String> reply = readSentence(in);
            if (reply.isEmpty()) continue;
            String type = reply.get(0);
            JSObject obj = new JSObject();
            for (int i = 1; i < reply.size(); i++) {
                String w = reply.get(i);
                if (w.startsWith("=")) {
                    int idx = w.indexOf('=', 1);
                    if (idx > 0) obj.put(w.substring(1, idx), w.substring(idx + 1));
                }
            }
            if ("!re".equals(type)) {
                rows.put(obj);
            } else if ("!trap".equals(type) || "!fatal".equals(type)) {
                traps.add(obj.getString("message", "RouterOS command error"));
            } else if ("!done".equals(type)) {
                if (!traps.isEmpty()) throw new RouterCommandException(String.join("; ", traps));
                return rows;
            }
        }
    }

    private Network findWifiNetwork() {
        try {
            Context ctx = getContext();
            if (ctx != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    for (Network network : cm.getAllNetworks()) {
                        NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                            return network;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private Socket createWifiBoundSocket(Network wifiNet) {
        try {
            if (wifiNet != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                return wifiNet.getSocketFactory().createSocket();
            }
        } catch (Exception ignored) {
        }
        return new Socket();
    }

    private static SSLSocketFactory createTrustAllSslSocketFactory() throws Exception {
        TrustManager[] trustAll = new TrustManager[]{
            new X509TrustManager() {
                @Override public void checkClientTrusted(X509Certificate[] chain, String authType) {}
                @Override public void checkServerTrusted(X509Certificate[] chain, String authType) {}
                @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            }
        };
        SSLContext sc = SSLContext.getInstance("TLS");
        sc.init(null, trustAll, new SecureRandom());
        return sc.getSocketFactory();
    }

    private static String intToIpLittleEndian(int ip) {
        if (ip == 0) return "";
        return (ip & 0xff) + "." + ((ip >> 8) & 0xff) + "." + ((ip >> 16) & 0xff) + "." + ((ip >> 24) & 0xff);
    }

    private static boolean isPrivateIpv4(String ip) {
        if (ip == null || ip.isEmpty()) return false;
        String[] parts = ip.split("\\.");
        if (parts.length != 4) return false;
        try {
            int a = Integer.parseInt(parts[0]);
            int b = Integer.parseInt(parts[1]);
            if (a == 10) return true;
            if (a == 192 && b == 168) return true;
            if (a == 172 && b >= 16 && b <= 31) return true;
            if (a == 169 && b == 254) return true;
            if (a == 100 && b >= 64 && b <= 127) return true;
        } catch (Exception ignored) {
        }
        return false;
    }

    /**
     * Detects active Wi-Fi connection, auto-discovers the MikroTik gateway IP
     * (e.g. 192.168.88.1, 10.5.50.1, 192.168.10.1), and probes which RouterOS
     * management ports (8728, 443, 80, 8729) are reachable over Wi-Fi.
     */
    @PluginMethod
    public void getWifiInfo(PluginCall call) {
        new Thread(() -> {
            try {
                Network wifiNet = findWifiNetwork();
                boolean wifiConnected = wifiNet != null;
                String gatewayIp = "";
                String localIp = "";

                Context ctx = getContext();
                if (ctx != null && wifiNet != null) {
                    ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                    if (cm != null) {
                        LinkProperties lp = cm.getLinkProperties(wifiNet);
                        if (lp != null) {
                            for (LinkAddress la : lp.getLinkAddresses()) {
                                InetAddress addr = la.getAddress();
                                if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                                    localIp = addr.getHostAddress();
                                    break;
                                }
                            }
                            for (RouteInfo route : lp.getRoutes()) {
                                InetAddress gw = route.getGateway();
                                if (gw instanceof Inet4Address && !gw.isAnyLocalAddress()) {
                                    String candidate = gw.getHostAddress();
                                    if (isPrivateIpv4(candidate)) {
                                        gatewayIp = candidate;
                                        if (route.isDefaultRoute()) break;
                                    }
                                }
                            }
                        }
                    }
                    if (gatewayIp.isEmpty()) {
                        try {
                            WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                            if (wm != null) {
                                DhcpInfo dhcp = wm.getDhcpInfo();
                                if (dhcp != null && dhcp.gateway != 0) {
                                    String candidate = intToIpLittleEndian(dhcp.gateway);
                                    if (isPrivateIpv4(candidate)) gatewayIp = candidate;
                                }
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    if (gatewayIp.isEmpty() && isPrivateIpv4(localIp)) {
                        int lastDot = localIp.lastIndexOf('.');
                        if (lastDot > 0) gatewayIp = localIp.substring(0, lastDot) + ".1";
                    }
                }

                JSArray reachablePorts = new JSArray();
                if (wifiConnected && !gatewayIp.isEmpty()) {
                    for (int p : DEFAULT_PORTS) {
                        try (Socket probe = createWifiBoundSocket(wifiNet)) {
                            probe.connect(new InetSocketAddress(gatewayIp, p), 900);
                            reachablePorts.put(p);
                        } catch (Exception ignored) {
                        }
                    }
                }

                JSObject ret = new JSObject();
                ret.put("wifiConnected", wifiConnected);
                ret.put("gatewayIp", gatewayIp.isEmpty() ? "192.168.88.1" : gatewayIp);
                ret.put("detectedGateway", !gatewayIp.isEmpty());
                ret.put("localIp", localIp);
                ret.put("reachablePorts", reachablePorts);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("wifiConnected", false);
                ret.put("gatewayIp", "192.168.88.1");
                ret.put("detectedGateway", false);
                ret.put("localIp", "");
                ret.put("reachablePorts", new JSArray());
                call.resolve(ret);
            }
        }).start();
    }

    private JSArray executeViaBinary(Network wifiNet, String host, int port, boolean useTls, String username, String password, JSArray commands) throws Exception {
        Socket raw = createWifiBoundSocket(wifiNet);
        Socket socket = null;
        try {
            raw.connect(new InetSocketAddress(host, port), 5000);
            raw.setSoTimeout(45000);
            if (useTls) {
                SSLSocketFactory factory = createTrustAllSslSocketFactory();
                SSLSocket ssl = (SSLSocket) factory.createSocket(raw, host, port, true);
                ssl.startHandshake();
                socket = ssl;
            } else {
                socket = raw;
            }

            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();

            List<String> loginWords = new ArrayList<>();
            loginWords.add("/login");
            loginWords.add("=name=" + username);
            loginWords.add("=password=" + password);
            try {
                runBinaryCommand(in, out, loginWords);
            } catch (RouterCommandException loginErr) {
                throw new Exception(loginErr.getMessage(), loginErr);
            }

            JSArray results = new JSArray();
            if (commands != null) {
                for (int i = 0; i < commands.length(); i++) {
                    JSONObject item = commands.getJSONObject(i);
                    boolean ignoreError = item.optBoolean("ignoreError", false);
                    List<String> words = new ArrayList<>();
                    words.add(item.getString("path"));
                    if (item.has("params") && !item.isNull("params")) {
                        JSONObject params = item.getJSONObject("params");
                        Iterator<String> keys = params.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            if (k.startsWith("?") || ".tag".equals(k)) {
                                words.add(k + "=" + params.getString(k));
                            } else {
                                words.add("=" + k + "=" + params.getString(k));
                            }
                        }
                    }
                    try {
                        results.put(runBinaryCommand(in, out, words));
                    } catch (Exception cmdErr) {
                        if (ignoreError) {
                            results.put(new JSArray());
                        } else {
                            throw cmdErr;
                        }
                    }
                }
            }
            return results;
        } finally {
            try { if (socket != null) socket.close(); } catch (Exception ignored) {}
            try { raw.close(); } catch (Exception ignored) {}
        }
    }

    private JSArray runSingleRestCommand(Network wifiNet, String protocol, String host, int port, String authHeader, SSLSocketFactory sslFactory, String rawPath, JSONObject params) throws Exception {
        String cleanPath = rawPath.replaceAll("^/+", "");
        String[] segments = cleanPath.split("/");
        String action = segments[segments.length - 1];
        StringBuilder resPath = new StringBuilder();
        for (int i = 0; i < segments.length - 1; i++) {
            resPath.append("/").append(segments[i]);
        }

        String method = "POST";
        String urlStr = protocol + "://" + host + ":" + port + "/rest/" + cleanPath;
        JSONObject body = params != null ? new JSONObject(params.toString()) : null;

        if ("print".equals(action)) {
            method = "GET";
            urlStr = protocol + "://" + host + ":" + port + "/rest" + resPath;
            body = null;
        } else if ("/file".equals(resPath.toString()) && ("add".equals(action) || "set".equals(action))) {
            method = "POST";
            urlStr = protocol + "://" + host + ":" + port + "/rest/" + cleanPath;
        } else if ("set".equals(action) && body != null && body.has(".id")) {
            String id = body.remove(".id").toString();
            method = "PATCH";
            urlStr = protocol + "://" + host + ":" + port + "/rest" + resPath + "/" + URLEncoder.encode(id, "UTF-8");
        } else if ("add".equals(action)) {
            method = "PUT";
            urlStr = protocol + "://" + host + ":" + port + "/rest" + resPath;
        } else if ("remove".equals(action) && body != null && body.has(".id")) {
            String id = body.remove(".id").toString();
            method = "DELETE";
            urlStr = protocol + "://" + host + ":" + port + "/rest" + resPath + "/" + URLEncoder.encode(id, "UTF-8");
            body = null;
        }

        URL url = new URL(urlStr);
        HttpURLConnection conn = (wifiNet != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP)
            ? (HttpURLConnection) wifiNet.openConnection(url)
            : (HttpURLConnection) url.openConnection();

        try {
            if ("https".equals(protocol) && conn instanceof HttpsURLConnection) {
                HttpsURLConnection https = (HttpsURLConnection) conn;
                https.setSSLSocketFactory(sslFactory);
                https.setHostnameVerifier((hostname, session) -> true);
            }
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(45000);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Authorization", authHeader);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "application/json");

            if (body != null) {
                conn.setDoOutput(true);
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                    os.flush();
                }
            }

            int status = conn.getResponseCode();
            InputStream stream = (status >= 200 && status < 300) ? conn.getInputStream() : conn.getErrorStream();
            String respText = "";
            if (stream != null) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = stream.read(buf)) != -1) baos.write(buf, 0, n);
                respText = baos.toString("UTF-8").trim();
            }

            if (status < 200 || status >= 300) {
                if (status == 401) throw new Exception("Invalid router username or password");
                throw new Exception("REST " + cleanPath + " failed (HTTP " + status + "): " + respText);
            }

            JSArray rows = new JSArray();
            if (!respText.isEmpty()) {
                if (respText.startsWith("[")) {
                    JSONArray arr = new JSONArray(respText);
                    for (int i = 0; i < arr.length(); i++) {
                        rows.put(arr.get(i));
                    }
                } else if (respText.startsWith("{")) {
                    rows.put(new JSONObject(respText));
                }
            }
            return rows;
        } finally {
            conn.disconnect();
        }
    }

    private JSArray executeViaRest(Network wifiNet, String protocol, String host, int port, String username, String password, JSArray commands) throws Exception {
        String rawCreds = username + ":" + (password != null ? password : "");
        String authHeader = "Basic " + Base64.encodeToString(rawCreds.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        SSLSocketFactory sslFactory = "https".equals(protocol) ? createTrustAllSslSocketFactory() : null;

        // Verify credentials & reachability if command batch is empty
        if (commands == null || commands.length() == 0) {
            runSingleRestCommand(wifiNet, protocol, host, port, authHeader, sslFactory, "/system/resource/print", null);
            return new JSArray();
        }

        JSArray results = new JSArray();
        for (int i = 0; i < commands.length(); i++) {
            JSONObject item = commands.getJSONObject(i);
            boolean ignoreError = item.optBoolean("ignoreError", false);
            String path = item.getString("path");
            JSONObject params = (item.has("params") && !item.isNull("params")) ? item.getJSONObject("params") : null;
            try {
                results.put(runSingleRestCommand(wifiNet, protocol, host, port, authHeader, sslFactory, path, params));
            } catch (Exception cmdErr) {
                if (ignoreError) {
                    results.put(new JSArray());
                } else {
                    throw cmdErr;
                }
            }
        }
        return results;
    }

    /**
     * Executes a batch of RouterOS commands over the local Wi-Fi network.
     * Automatically falls back across Binary API (8728) -> REST HTTPS (443) -> REST HTTP (80) -> API-SSL (8729)
     * so BOTH brand-new and already-configured routers connect reliably.
     * Input: { host, port (optional: 0 = auto), username, password, commands: [{ path, params, ignoreError }] }
     */
    @PluginMethod
    public void executeBatch(PluginCall call) {
        String host = call.getString("host", "192.168.88.1");
        Integer reqPortObj = call.getInt("port", 0);
        int reqPort = reqPortObj != null ? reqPortObj : 0;
        String username = call.getString("username", "admin");
        String password = call.getString("password", "");
        JSArray commands = call.getArray("commands");

        new Thread(() -> {
            Network wifiNet = findWifiNetwork();
            int[] portsToTry = reqPort > 0 ? new int[]{reqPort} : DEFAULT_PORTS;
            List<String> errors = new ArrayList<>();

            for (int p : portsToTry) {
                try {
                    JSArray results;
                    String transport;
                    if (p == 8728 || p == 8729) {
                        results = executeViaBinary(wifiNet, host, p, p == 8729, username, password, commands);
                        transport = (p == 8729 ? "api-ssl:" : "api:") + p;
                    } else {
                        String proto = (p == 443 || p == 8443) ? "https" : "http";
                        results = executeViaRest(wifiNet, proto, host, p, username, password, commands);
                        transport = "rest-" + proto + ":" + p;
                    }

                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    ret.put("transport", transport);
                    ret.put("results", results);
                    call.resolve(ret);
                    return;
                } catch (RouterCommandException rce) {
                    String msg = rce.getMessage() != null ? rce.getMessage() : "RouterOS command rejected";
                    call.reject("RouterOS setup error on " + host + " (port " + p + "): " + msg, rce);
                    return;
                } catch (Exception e) {
                    String msg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                    // Fail fast on explicit bad password instead of trying every port with wrong password
                    if (msg.toLowerCase().contains("invalid user name or password") || msg.toLowerCase().contains("invalid router username")) {
                        call.reject("Wrong MikroTik username or password on " + host + ".", e);
                        return;
                    }
                    errors.add(p + ": " + msg);
                }
            }

            call.reject("Could not reach MikroTik at " + host + " over Wi-Fi. Make sure you are on the router's Wi-Fi and IP -> Services (api 8728 or www-ssl 443) is enabled. (" + String.join(" | ", errors) + ")");
        }).start();
    }
}
