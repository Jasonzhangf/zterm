package com.zterm.android;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Client-only network fingerprint owner.
 *
 * Reads ConnectivityManager active networks and their interface addresses so
 * the JS-side NetworkIdentityRuntime can detect WiFi/cellular/VPN/IP changes
 * and bump its generation. The daemon must never receive this data; the JS
 * owner decides locally when to retire stale physical transports.
 */
@CapacitorPlugin(name = "NetworkIdentity")
public class NetworkIdentityPlugin extends Plugin {

    @PluginMethod
    public void snapshot(PluginCall call) {
        Context ctx = getContext();
        ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) {
            call.reject("ConnectivityManager not available");
            return;
        }
        try {
            JSObject result = buildSnapshot(cm);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() != null ? error.getMessage() : "snapshot failed");
        }
    }

    @PluginMethod
    public void localAddresses(PluginCall call) {
        try {
            ConnectivityManager cm = Objects.requireNonNull(
                (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE),
                "ConnectivityManager not available");
            call.resolve(buildLocalAddressesSnapshot(cm));
        } catch (Exception error) {
            call.reject(error.getMessage() != null ? error.getMessage() : "localAddresses failed");
        }
    }

    private static String stripZone(String raw) {
        int percent = raw.indexOf('%');
        return percent >= 0 ? raw.substring(0, percent) : raw;
    }

    private static JSObject toAddressObject(InetAddress address, String ifaceName, boolean vpn, String transport) {
        String host = address != null ? address.getHostAddress() : null;
        JSObject item = new JSObject();
        item.put("address", host != null ? stripZone(host) : "");
        item.put("interfaceName", ifaceName != null ? ifaceName : "");
        item.put("family", address instanceof Inet4Address ? "ipv4" : "ipv6");
        item.put("vpn", vpn);
        item.put("transport", transport != null ? transport : "unknown");
        return item;
    }

    private static Stream<JSObject> readNetworkAddresses(ConnectivityManager cm, Network network) {
        NetworkCapabilities caps = cm.getNetworkCapabilities(network);
        boolean vpn = caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
        String transport = caps != null ? classify(caps) : "unknown";
        LinkProperties link = cm.getLinkProperties(network);
        String ifaceName = link != null ? link.getInterfaceName() : "";
        List<LinkAddress> addrs = link != null && link.getLinkAddresses() != null
            ? link.getLinkAddresses()
            : Collections.emptyList();
        return addrs.stream()
            .map(LinkAddress::getAddress)
            .filter(Objects::nonNull)
            .map(addr -> toAddressObject(addr, ifaceName, vpn, transport));
    }

    private static Stream<JSObject> readInterfaceAddresses(NetworkInterface iface) {
        try {
            boolean active = iface.isUp() && !iface.isLoopback();
            String name = iface.getName() != null ? iface.getName() : "";
            boolean vpnHint = name.startsWith("tun") || name.startsWith("utun") || name.startsWith("wg") || name.startsWith("tailscale");
            return active
                ? Collections.list(iface.getInetAddresses()).stream()
                    .filter(Objects::nonNull)
                    .map(addr -> toAddressObject(addr, name, vpnHint, vpnHint ? "vpn" : "unknown"))
                : Stream.empty();
        } catch (Exception ignored) {
            return Stream.empty();
        }
    }

    private static JSObject buildLocalAddressesSnapshot(ConnectivityManager cm) {
        Network activeNetwork = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? cm.getActiveNetwork() : null;
        NetworkCapabilities activeCaps = activeNetwork != null ? cm.getNetworkCapabilities(activeNetwork) : null;
        boolean connected = activeCaps != null;
        String connectionType = activeCaps != null ? classify(activeCaps) : "none";
        Stream<JSObject> activeStream = activeNetwork != null
            ? readNetworkAddresses(cm, activeNetwork)
            : Stream.empty();
        Stream<JSObject> ifaceStream;
        try {
            ifaceStream = Collections.list(NetworkInterface.getNetworkInterfaces()).stream()
                .filter(Objects::nonNull)
                .flatMap(NetworkIdentityPlugin::readInterfaceAddresses);
        } catch (Exception ignored) {
            ifaceStream = Stream.empty();
        }
        JSArray addresses = new JSArray();
        Stream.concat(activeStream, ifaceStream)
            .filter(entry -> !entry.getString("address", "").isEmpty())
            .collect(Collectors.toList())
            .forEach(addresses::put);
        JSObject result = new JSObject();
        result.put("connected", connected);
        result.put("connectionType", connectionType);
        result.put("addresses", addresses);
        return result;
    }

    private static JSObject buildSnapshot(ConnectivityManager cm) {
        JSArray interfaces = new JSArray();
        String connectionType = "none";
        boolean connected = false;
        Network activeNetwork = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? cm.getActiveNetwork() : null;
        if (activeNetwork != null) {
            NetworkCapabilities activeCaps = cm.getNetworkCapabilities(activeNetwork);
            if (activeCaps != null) {
                connectionType = classify(activeCaps);
                connected = true;
                JSObject entry = new JSObject();
                entry.put("vpn", activeCaps.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
                entry.put("validated", activeCaps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED));
                entry.put("transport", connectionType);
                StringBuilder signature = new StringBuilder();
                LinkProperties link = cm.getLinkProperties(activeNetwork);
                if (link != null && link.getLinkAddresses() != null) {
                    List<String> addresses = new ArrayList<>();
                    for (LinkAddress linkAddress : link.getLinkAddresses()) {
                        InetAddress address = linkAddress.getAddress();
                        String host = address.getHostAddress();
                        if (host == null) {
                            continue;
                        }
                        int percent = host.indexOf('%');
                        if (percent >= 0) {
                            host = host.substring(0, percent);
                        }
                        addresses.add((address instanceof Inet4Address ? "v4:" : "v6:") + host);
                    }
                    java.util.Collections.sort(addresses);
                    for (String address : addresses) {
                        if (signature.length() > 0) {
                            signature.append(',');
                        }
                        signature.append(address);
                    }
                }
                entry.put("addressesSignature", signature.toString());
                String ifaceName = link != null ? link.getInterfaceName() : null;
                entry.put("name", ifaceName != null ? ifaceName : "");
                interfaces.put(entry);
            }
        }
        JSObject result = new JSObject();
        result.put("connected", connected);
        result.put("connectionType", connectionType);
        result.put("interfaces", interfaces);
        return result;
    }

    private static String classify(NetworkCapabilities caps) {
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            return "wifi";
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
            return "cellular";
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
            return "ethernet";
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            return "vpn";
        }
        return "unknown";
    }
}
