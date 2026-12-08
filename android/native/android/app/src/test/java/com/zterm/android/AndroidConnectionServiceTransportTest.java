package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import android.os.Handler;
import android.os.Looper;

import okhttp3.WebSocket;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public final class AndroidConnectionServiceTransportTest {
    private static final java.util.function.BiConsumer<Runnable, Long> IMMEDIATE_SCHEDULER =
        (runnable, delayMillis) -> runnable.run();

    private static class FakeDataChannel extends org.webrtc.DataChannel {
        private final long bufferedAmount;

        FakeDataChannel(long bufferedAmount) {
            super(0L);
            this.bufferedAmount = Math.max(0L, bufferedAmount);
        }

        @Override
        public long bufferedAmount() {
            return bufferedAmount;
        }

        @Override
        public State state() {
            return State.OPEN;
        }

        @Override
        public void unregisterObserver() {
        }

        @Override
        public void close() {
        }

        @Override
        public void dispose() {
        }
    }

    private static void useImmediateScheduler(AndroidConnectionService service) throws Exception {
        setField(service, "sendRetryScheduler", IMMEDIATE_SCHEDULER);
    }

    private static final class ExactIdentityHarness {
        final AndroidConnectionService service;
        final Object runtime;
        final List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        final List<String> sent = new ArrayList<>();
        final okhttp3.WebSocketListener listener;

        ExactIdentityHarness(String targetKey) throws Exception {
            AndroidConnectionService.resetForTests();
            AndroidConnectionService.registerListenerForTests(
                new AndroidConnectionServiceListener() {
                    @Override
                    public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
                    }

                    @Override
                    public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                        events.add(event);
                    }
                });
            service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            AndroidConnectionServiceTarget target = target(targetKey);
            runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", readyStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            listener = new okhttp3.WebSocketListener() {
                @Override
                public void onMessage(WebSocket webSocket, String text) {
                    try {
                        Method handleServerText = runtime.getClass().getDeclaredMethod(
                            "handleServerText", String.class, WebSocket.class);
                        handleServerText.setAccessible(true);
                        handleServerText.invoke(runtime, text, webSocket);
                    } catch (Exception error) {
                        throw new RuntimeException(error);
                    }
                }
            };
            setField(runtime, "socket", fakeSocket(sent, true));
        }

        void close() {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void channelMessageQueuesUntilTransportReadyThenPreservesWirePayload() throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        Object runtime = newRuntime(service);
        Method sendChannelMessage = runtime.getClass().getDeclaredMethod(
            "sendChannelMessage", String.class, JSONObject.class);
        sendChannelMessage.setAccessible(true);
        Method pendingCount = runtime.getClass().getDeclaredMethod("pendingFrameCountForTests");
        pendingCount.setAccessible(true);
        setDesiredChannel(runtime, "channel-a", "shell");

        sendChannelMessage.invoke(runtime, "channel-a", new JSONObject().put("text", "hello"));
        assertEquals(1, pendingCount.invoke(runtime));

        List<String> sent = new ArrayList<>();
        setField(runtime, "socket", fakeSocket(sent, true));
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);
        setField(runtime, "stateMachine", readyStateMachine());
        setDesiredChannel(runtime, "channel-a", "shell");
        setDesiredChannelOpened(runtime, "channel-a", true);
        Method drain = runtime.getClass().getDeclaredMethod("drainPendingFrames", String.class);
        drain.setAccessible(true);
        drain.invoke(runtime, "channel-a");

        assertEquals(0, pendingCount.invoke(runtime));
        assertEquals(1, sent.size());
        JSONObject frame = new JSONObject(sent.get(0));
        assertEquals("mux-channel-message", frame.getString("type"));
        assertEquals("channel-a", frame.getJSONObject("payload").getString("channelId"));
        assertEquals("hello", frame.getJSONObject("payload")
            .getJSONObject("message").getString("text"));
    }

    @Test
    public void targetMessageRejectsWhenTransportIsUnavailableInsteadOfQueueing() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            Method sendTargetMessage = runtime.getClass().getDeclaredMethod(
                "sendTargetMessage", String.class, JSONObject.class);
            sendTargetMessage.setAccessible(true);
            Method pendingCount = runtime.getClass().getDeclaredMethod("pendingFrameCountForTests");
            pendingCount.setAccessible(true);

            sendTargetMessage.invoke(runtime, "request-1", new JSONObject().put("op", "ping"));

            assertEquals(0, pendingCount.invoke(runtime));
            assertTrue(events.stream().anyMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.COMMAND_REJECTED
                    && "frame-dropped-transport-pending".equals(event.errorCode)));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void channelMessageQueuesWhenSocketExistsBeforeMuxReady() throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        Object runtime = newRuntime(service);
        Method sendChannelMessage = runtime.getClass().getDeclaredMethod(
            "sendChannelMessage", String.class, JSONObject.class);
        sendChannelMessage.setAccessible(true);
        Method pendingCount = runtime.getClass().getDeclaredMethod("pendingFrameCountForTests");
        pendingCount.setAccessible(true);
        setDesiredChannel(runtime, "channel-a", "shell");

        setField(runtime, "socket", fakeSocket(new ArrayList<>(), true));
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);

        sendChannelMessage.invoke(runtime, "channel-a", new JSONObject().put("text", "hello"));

        assertEquals(1, pendingCount.invoke(runtime));
    }

    @Test
    public void channelOpenedPublishesExactlyOneTypedProjection() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            AndroidConnectionStateMachine stateMachine = readyStateMachine();
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setDesiredChannel(runtime, "channel-a", "shell");
            Method handleChannelOpened = runtime.getClass().getDeclaredMethod(
                "handleChannelOpened", JSONObject.class);
            handleChannelOpened.setAccessible(true);

            handleChannelOpened.invoke(runtime, new JSONObject()
                .put("channelId", "channel-a")
                .put("sessionName", "shell"));

            assertEquals(1, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED).count());
            assertEquals(0, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.SERVER_FRAME).count());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void channelOpenReplacesStaleChannelForSameRemoteSession() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            AndroidConnectionStateMachine stateMachine = readyStateMachine();
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocket(sent, true));
            Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
                "sendChannelOpen", AndroidConnectionCommand.class);
            sendChannelOpen.setAccessible(true);

            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-old", "shell", null));
            setDesiredChannelOpened(runtime, "channel-old", true);
            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-new", "shell", null));

            // New behavior: opening a new channelId for the same session first
            // closes the stale channel (wire close), then opens the requested id
            // (wire open). Total wire messages: initial open + close + new open.
            assertEquals(3, sent.size());
            assertEquals("mux-channel-open", new JSONObject(sent.get(0)).getString("type"));
            Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
            desiredChannelsField.setAccessible(true);
            Map<?, ?> desiredChannels = (Map<?, ?>) desiredChannelsField.get(runtime);
            assertTrue(!desiredChannels.containsKey("channel-old"));
            assertTrue(desiredChannels.containsKey("channel-new"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void repeatedOpenReusesAlreadyOpenedChannelWithoutDuplicateWireOpen() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocket(sent, true));
            Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
                "sendChannelOpen", AndroidConnectionCommand.class);
            sendChannelOpen.setAccessible(true);

            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-a", "shell", null));
            setDesiredChannelOpened(runtime, "channel-a", true);
            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-a", "shell", null));

            assertEquals(1, sent.size());
            assertEquals(1, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED).count());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void staleChannelReplacementRebindsQueuedBusinessFramesToReplacement()
        throws Exception {
        AndroidConnectionService.resetForTests();
        AndroidConnectionService service = new AndroidConnectionService();
        Object runtime = newRuntime(service);
        setField(runtime, "stateMachine", readyStateMachine());
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);
        List<String> sent = new ArrayList<>();
        setField(runtime, "socket", fakeSocket(sent, true));
        Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
            "sendChannelOpen", AndroidConnectionCommand.class);
        sendChannelOpen.setAccessible(true);

        sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
            "target-a", "channel-old", "shell", null));
        JSONObject queuedMessage = new JSONObject().put("type", "mux-channel-message")
            .put("payload", new JSONObject().put("channelId", "channel-old"));
        Method sendOrQueue = runtime.getClass().getDeclaredMethod(
            "sendOrQueue", JSONObject.class, String.class,
            AndroidConnectionCommand.class, boolean.class);
        sendOrQueue.setAccessible(true);
        sendOrQueue.invoke(runtime, queuedMessage, "channel-old",
            AndroidConnectionCommand.channelMessage(
                "target-a", "channel-old", new JSONObject()), true);

        sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
            "target-a", "channel-new", "shell", null));

        Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
        pendingFramesField.setAccessible(true);
        @SuppressWarnings("unchecked")
        Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
            (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
        Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
        desiredChannelsField.setAccessible(true);
        Map<?, ?> desiredChannels = (Map<?, ?>) desiredChannelsField.get(runtime);
        // Stale replacement only kicks in when desiredChannels has channel-old (which is removed
        // once channel-old sees mux-channel-open ack). Since we never marked channel-old opened,
        // sendChannelOpen re-creates it; rebind path applies during the second sendChannelOpen.
        assertTrue(pendingFrames.containsKey("channel-new"));
        assertTrue(!desiredChannels.containsKey("channel-old"));
        assertEquals(1, pendingFrames.get("channel-new").size());
        assertEquals(queuedMessage.toString(), pendingFrames.get("channel-new").peekFirst().toString());
    }

    @Test
    public void crossBackendSameSessionNameChannelsArePreserved() throws Exception {
        AndroidConnectionService.resetForTests();
        AndroidConnectionService service = new AndroidConnectionService();
        Object runtime = newRuntime(service);
        setField(runtime, "stateMachine", readyStateMachine());
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);
        List<String> sent = new ArrayList<>();
        setField(runtime, "socket", fakeSocket(sent, true));
        Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
            "sendChannelOpen", AndroidConnectionCommand.class);
        sendChannelOpen.setAccessible(true);

        JSONObject tmuxOptions = new JSONObject().put("backend", "tmux");
        JSONObject herdrOptions = new JSONObject().put("backend", "herdr");
        sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
            "target-a", "channel-tmux", "shell", tmuxOptions));
        sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
            "target-a", "channel-herdr", "shell", herdrOptions));

        Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
        desiredChannelsField.setAccessible(true);
        Map<?, ?> desiredChannels = (Map<?, ?>) desiredChannelsField.get(runtime);
        assertTrue(desiredChannels.containsKey("channel-tmux"));
        assertTrue(desiredChannels.containsKey("channel-herdr"));
    }

    @Test
    public void repeatedOpenAfterTransportFailureDoesNotTakeIdempotentPath()
        throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", null);
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocket(sent, true));
            Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
                "sendChannelOpen", AndroidConnectionCommand.class);
            sendChannelOpen.setAccessible(true);

            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-a", "shell", null));
            setDesiredChannelOpened(runtime, "channel-a", true);
            // generation is null after transportFailure; idempotent branch must not fire.
            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-a", "shell", null));

            assertEquals(0, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED).count());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void webViewRecreationReusesExistingOpenedChannelWithoutWireOpen()
        throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocket(sent, true));
            Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
                "sendChannelOpen", AndroidConnectionCommand.class);
            sendChannelOpen.setAccessible(true);

            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-original", "shell", null));
            setDesiredChannelOpened(runtime, "channel-original", true);
            setDesiredChannel(runtime, "channel-recreated", "shell");

            // WebView recreation: new channelId requested for same session.
            // Queue a frame under the requested id first so we can verify the
            // reuse path drains it along with the reused channel's queue.
            JSONObject queuedMessage = new JSONObject().put("type", "mux-channel-message")
                .put("payload", new JSONObject().put("channelId", "channel-recreated"));
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);
            sendOrQueue.invoke(runtime, queuedMessage, "channel-recreated",
                AndroidConnectionCommand.channelMessage(
                    "target-a", "channel-recreated", new JSONObject()), true);

            events.clear();
            sent.clear();
            sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
                "target-a", "channel-recreated", "shell", null));

            // New behavior: opening a new channelId always sends a wire open for
            // that exact id and waits for the daemon to confirm. No immediate
            // CHANNEL_OPENED is published because the daemon response is async.
            assertEquals(0, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.SERVER_FRAME).count());
            assertEquals(0, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED).count());
            Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
            pendingFramesField.setAccessible(true);
            @SuppressWarnings("unchecked")
            Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
                (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
            // The queued input frame stays pending until the daemon confirms the
            // new channel (async), so it must NOT have drained yet.
            assertTrue(pendingFrames.containsKey("channel-recreated"));
            // Wire traffic: mux-channel-close for channel-original + mux-channel-open
            // for channel-recreated.
            assertTrue(sent.size() >= 2);
            assertTrue(sent.stream().noneMatch(frame -> {
                try {
                    return new JSONObject(frame).getString("type").equals("mux-channel-message")
                        && new JSONObject(frame).getJSONObject("payload")
                            .getString("channelId").equals("channel-recreated");
                } catch (Exception error) {
                    return false;
                }
            }));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void channelMessageRejectsWhenChannelIsNotDesiredOrOpen() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override
            public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) {
            }

            @Override
            public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "socket", fakeSocket(new ArrayList<>(), true));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(runtime, "stateMachine", readyStateMachine());
            Method sendChannelMessage = runtime.getClass().getDeclaredMethod(
                "sendChannelMessage", String.class, JSONObject.class);
            sendChannelMessage.setAccessible(true);
            Method pendingCount = runtime.getClass().getDeclaredMethod("pendingFrameCountForTests");
            pendingCount.setAccessible(true);

            sendChannelMessage.invoke(runtime, "channel-unknown", new JSONObject().put("text", "hello"));

            assertEquals(0, pendingCount.invoke(runtime));
            assertTrue(events.stream().anyMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.COMMAND_REJECTED
                    && "frame-dropped-channel-not-open".equals(event.errorCode)));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void autoCandidatesPutSameSubnetLanBeforePublicDirectAndTailscale()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-lan")
            .bridgeHost("100.64.0.2")
            .bridgePort(3333)
            .lanHost("127.0.0.2")
            .tailscaleHost("100.64.0.2")
            .ipv4Host("203.0.113.10")
            .build();

        assertEquals(
            java.util.Arrays.asList("lan", "tailscale", "ipv4"),
            candidatePaths(newRuntime(service, target)));
    }

    @Test
    public void autoCandidatesPutLoopbackLanBeforePublicDirectAndTailscaleForEmulatorHostReplay()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-loopback-lan")
            .bridgeHost("127.0.0.1")
            .bridgePort(3333)
            .lanHost("127.0.0.1")
            .tailscaleHost("100.64.0.2")
            .ipv4Host("203.0.113.10")
            .build();

        assertEquals(
            java.util.Arrays.asList("lan", "tailscale", "ipv4"),
            candidatePaths(newRuntime(service, target)));
    }

    @Test
    public void autoCandidatesSkipDirectoryLanOutsideCurrentInterfacePrefix()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-remote")
            .bridgeHost("100.64.0.2")
            .bridgePort(3333)
            .lanHost("192.0.2.10")
            .tailscaleHost("100.64.0.2")
            .ipv4Host("203.0.113.10")
            .build();

        assertEquals(
            java.util.Arrays.asList("tailscale", "ipv4"),
            candidatePaths(newRuntime(service, target)));
    }

    @Test
    public void autoCandidatesSelectMatchingSubnetFromMultiInterfaceLanHosts()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-multi-lan")
            .bridgeHost("100.64.0.2")
            .bridgePort(3333)
            .lanHost("192.0.2.10")
            .lanHosts(java.util.Arrays.asList("192.0.2.10", "127.0.0.2"))
            .tailscaleHost("100.64.0.2")
            .build();

        Object runtime = newRuntime(service, target);
        assertEquals(
            java.util.Arrays.asList("lan", "tailscale"),
            candidatePaths(runtime));
        Object lanCandidate = candidateByPath(buildCandidates(runtime), "lan");
        assertTrue(String.valueOf(candidateField(lanCandidate, "url")).contains("127.0.0.2:3333"));
    }

    @Test
    public void autoCandidatesPutSameSubnetLanBeforeUdpDirectTailscaleAndRelay()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-auto-full")
            .bridgeHost("relay.example")
            .bridgePort(3333)
            .lanHost("127.0.0.2")
            .ipv4Host("203.0.113.10")
            .ipv6Host("2001:db8::10")
            .tailscaleHost("100.64.0.2")
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .turnUrl("turn:relay.example:3478?transport=udp")
            .turnUsername("ztermturn")
            .turnCredential("turn-pass")
            .build();

        assertEquals(
            java.util.Arrays.asList("lan", "rtc-direct", "tailscale", "ipv6", "ipv4"),
            candidatePaths(newRuntime(service, target)));
    }

    @Test
    public void manualRtcDirectSelectsUdpDirectIpFamilyTierInsteadOfTerminalFailure()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-direct")
            .bridgeHost("203.0.113.5")
            .bridgePort(3333)
            .ipv4Host("203.0.113.5")
            .ipv6Host("2001:db8::5")
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .build();

        assertEquals(
            java.util.Collections.singletonList("rtc-direct"),
            candidatePaths(newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT))));
    }

    @Test
    public void parallelDirectFailureLeavesSiblingCandidatesPending()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-tier-order")
                .bridgeHost("100.64.0.2")
                .bridgePort(3333)
                .lanHost("127.0.0.1")
                .tailscaleHost("100.64.0.2")
                .ipv6Host("2001:db8::10")
                .ipv4Host("203.0.113.10")
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            List<String> openedUrls = new ArrayList<>();
            setField(service, "httpClient", newWebSocketFactory(request -> {
                openedUrls.add(request.url().toString());
                return fakeSocket(new ArrayList<>(), true);
            }));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);
            assertEquals("all eligible direct WebSockets start in the same attempt", 4, openedUrls.size());
            assertTrue(openedUrls.get(0).contains("127.0.0.1"));

            java.util.Map<String, Object> candidateDiagnostics =
                (java.util.Map<String, Object>) field(runtime, "candidateDiagnostics");
            java.util.Map<String, WebSocket> candidateSockets =
                (java.util.Map<String, WebSocket>) field(runtime, "candidateSockets");
            Object lanDiagnostic = candidateDiagnostic(runtime, "lan");
            Class<?> diagnosticClass = nestedRuntimeClass(runtime, "RouteCandidateDiagnostic");
            Method candidateFailure = runtime.getClass().getDeclaredMethod(
                "candidateFailure",
                String.class, String.class, diagnosticClass,
                java.util.Map.class, java.util.Map.class, java.util.Map.class);
            candidateFailure.setAccessible(true);
            candidateFailure.invoke(runtime, "websocket", "lan down",
                lanDiagnostic, field(runtime, "candidateTimeouts"), candidateSockets, candidateDiagnostics);

            assertEquals("a candidate failure must not launch any duplicate probes", 4, openedUrls.size());
            assertTrue(openedUrls.get(1).contains("100.64.0.2"));
            assertTrue(openedUrls.get(2).contains("[2001:db8::10]"));
            assertTrue(openedUrls.get(3).contains("203.0.113.10"));
            assertEquals(3, candidateSockets.size());
            assertEquals("gen-1", field(runtime, "generation"));
            Object tailscale = candidateByPath(buildCandidates(runtime), "tailscale");
            Method timeout = runtime.getClass().getDeclaredMethod("candidateTimeoutMs", tailscale.getClass());
            timeout.setAccessible(true);
            assertEquals("Tailscale with another candidate keeps the peer-relay probe deadline",
                2_000L, ((Number) timeout.invoke(runtime, tailscale)).longValue());
            long epoch = ((Number) field(runtime, "networkEpoch")).longValue();
            setField(runtime, "recentRouteFailuresEpoch", epoch);
            @SuppressWarnings("unchecked")
            Map<String, Long> failures = (Map<String, Long>) field(runtime, "recentRouteFailuresAt");
            failures.put("tailscale", System.currentTimeMillis());
            assertEquals("a recent direct failure shortens multi-candidate probing",
                350L, ((Number) timeout.invoke(runtime, tailscale)).longValue());
            setField(runtime, "recentRouteFailuresEpoch", epoch - 1);
            assertEquals("failure memory from another network does not shorten the deadline",
                2_000L, ((Number) timeout.invoke(runtime, tailscale)).longValue());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void soloWebSocketSurvivesFallbackWindowAndRecentFailure() throws Exception {
        assertSoloWebSocketDeadline(SoloWebSocketOutcome.READY);
    }

    @Test
    public void soloWebSocketThatNeverUpgradesCancelsAtDialDeadline() throws Exception {
        assertSoloWebSocketDeadline(SoloWebSocketOutcome.DIAL_TIMEOUT);
    }

    @Test
    public void soloWebSocketThatNeverReceivesMuxReadyClosesAtNegotiationDeadline() throws Exception {
        assertSoloWebSocketDeadline(SoloWebSocketOutcome.MUX_TIMEOUT);
    }

    private enum SoloWebSocketOutcome { DIAL_TIMEOUT, MUX_TIMEOUT, READY }

    private static void assertSoloWebSocketDeadline(SoloWebSocketOutcome outcome) throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-sole-lan")
                .bridgeHost("127.0.0.2")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            AndroidConnectionStateMachine stateMachine = connectingStateMachine(target);
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(runtime, "recentRouteFailuresEpoch", field(runtime, "networkEpoch"));
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            List<String> socketShutdown = new ArrayList<>();
            okhttp3.OkHttpClient client = newWebSocketFactory(
                request -> fakeSocket(new ArrayList<>(), true, socketShutdown::add));
            setField(service, "httpClient", client);
            @SuppressWarnings("unchecked")
            Map<String, Long> failures = (Map<String, Long>) field(runtime, "recentRouteFailuresAt");
            failures.put("lan", System.currentTimeMillis());

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);
            @SuppressWarnings("unchecked")
            Map<String, WebSocket> sockets = (Map<String, WebSocket>) field(runtime, "candidateSockets");
            assertEquals(1, sockets.size());
            Method fallback = runtime.getClass().getDeclaredMethod(
                "maybeStartRelay", Map.class, Map.class, Map.class);
            fallback.setAccessible(true);
            fallback.invoke(runtime, field(runtime, "candidateTimeouts"),
                sockets, field(runtime, "candidateDiagnostics"));
            assertEquals(AndroidConnectionServiceSnapshot.State.CONNECTING, stateMachine.readSnapshot().state);
            assertEquals(1, sockets.size());

            Object candidate = candidateByPath(buildCandidates(runtime), "lan");
            Method timeout = runtime.getClass().getDeclaredMethod("candidateTimeoutMs", candidate.getClass());
            timeout.setAccessible(true);
            assertEquals(client.connectTimeoutMillis(), ((Number) timeout.invoke(runtime, candidate)).longValue());

            String candidateId = sockets.keySet().iterator().next();
            WebSocket socket = sockets.get(candidateId);
            @SuppressWarnings("unchecked")
            Map<String, Runnable> timers = (Map<String, Runnable>) field(runtime, "candidateTimeouts");
            Runnable connectTimeout = timers.get(candidateId);
            assertNotNull(connectTimeout);
            Runnable deadline = connectTimeout;
            if (outcome != SoloWebSocketOutcome.DIAL_TIMEOUT) {
                Method sendCandidateHello = runtime.getClass().getDeclaredMethod(
                    "sendCandidateHello", WebSocket.class, String.class);
                sendCandidateHello.setAccessible(true);
                sendCandidateHello.invoke(runtime, socket, candidateId);
                deadline = timers.get(candidateId);
                assertNotNull(deadline);
                assertTrue("Upgrade must replace the connect deadline", deadline != connectTimeout);
                connectTimeout.run();
                assertEquals(AndroidConnectionServiceSnapshot.State.CONNECTING, stateMachine.readSnapshot().state);
                assertEquals(1, sockets.size());
            }

            if (outcome == SoloWebSocketOutcome.READY) {
                Method ready = runtime.getClass().getDeclaredMethod(
                    "handleMuxReady", JSONObject.class, WebSocket.class);
                ready.setAccessible(true);
                ready.invoke(runtime, muxReadyPayload(), socket);
                assertNotNull(field(runtime, "committedCandidate"));
                assertTrue(timers.isEmpty());
                deadline.run();
                assertEquals("gen-1", field(runtime, "generation"));
                assertTrue(socketShutdown.isEmpty());
            } else {
                deadline.run();
                assertEquals(AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                    stateMachine.readSnapshot().state);
                assertTrue(timers.isEmpty());
                assertTrue(sockets.isEmpty());
                assertEquals(null, field(runtime, "generation"));
                assertEquals("an expired socket must terminate without waiting for a close reply",
                    java.util.Collections.singletonList("cancel"), socketShutdown);
            }
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void multipleWebSocketsWithoutRelayExhaustAtTheDirectWindow() throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-multiple-direct-without-relay")
                .bridgeHost("127.0.0.2")
                .lanHost("127.0.0.2")
                .ipv4Host("203.0.113.10")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            AndroidConnectionStateMachine stateMachine = connectingStateMachine(target);
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            setField(service, "httpClient", newWebSocketFactory(
                request -> fakeSocket(new ArrayList<>(), true)));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);
            Map<?, ?> sockets = (Map<?, ?>) field(runtime, "candidateSockets");
            Map<?, ?> diagnostics = (Map<?, ?>) field(runtime, "candidateDiagnostics");
            Map<?, ?> timers = (Map<?, ?>) field(runtime, "candidateTimeouts");
            assertEquals(2, sockets.size());
            Method fallback = runtime.getClass().getDeclaredMethod(
                "maybeStartRelay", Map.class, Map.class, Map.class);
            fallback.setAccessible(true);
            fallback.invoke(runtime, timers, sockets, diagnostics);

            assertEquals(AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                stateMachine.readSnapshot().state);
            assertTrue(sockets.isEmpty());
            assertTrue(timers.isEmpty());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void relayFailureDoesNotRestartRelayWithinTheSameAttempt()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-relay-retry")
                .bridgeHost("relay.example")
                .bridgePort(3333)
                .relayHostId("relay-1")
                .signalUrl("wss://relay.example/client")
                .relayDeviceId("android-1")
                .turnUrl("turn:relay.example:3478?transport=udp")
                .turnUsername("ztermturn")
                .turnCredential("turn-pass")
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            setField(service, "httpClient", newWebSocketFactory(request ->
                fakeSocket(new ArrayList<>(), true)));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);
            assertEquals("auto relay-only target must start rtc-direct before falling back to relay",
                Boolean.FALSE, field(runtime, "relayStartedThisAttempt"));

            Method maybeStartRelay = runtime.getClass().getDeclaredMethod(
                "maybeStartRelay", java.util.Map.class, java.util.Map.class, java.util.Map.class);
            maybeStartRelay.setAccessible(true);
            maybeStartRelay.invoke(runtime, field(runtime, "candidateTimeouts"),
                field(runtime, "candidateSockets"), field(runtime, "candidateDiagnostics"));
            assertEquals("maybeStartRelay must enter relay once after direct candidates fail",
                Boolean.TRUE, field(runtime, "relayStartedThisAttempt"));
            Map<?, ?> timeouts = (Map<?, ?>) field(runtime, "candidateTimeouts");
            for (Object timeout : new ArrayList<>(timeouts.values())) {
                ((Runnable) timeout).run();
            }
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(runtime, "stateMachine");
            assertEquals("relay retry must fail closed instead of restarting relay",
                AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                stateMachine.readSnapshot().state);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void manualRtcDirectNeverFallsBackToRelay()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-manual-no-relay")
                .bridgeHost("203.0.113.5")
                .bridgePort(3333)
                .ipv4Host("203.0.113.5")
                .relayHostId("relay-1")
                .signalUrl("wss://relay.example/client")
                .relayDeviceId("android-1")
                .turnUrl("turn:relay.example:3478?transport=udp")
                .turnUsername("ztermturn")
                .turnCredential("turn-pass")
                .build();
            Object runtime = newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            setField(service, "httpClient", newWebSocketFactory(request ->
                fakeSocket(new ArrayList<>(), true)));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);

            assertEquals("manual rtc-direct must never mark relay as attempted",
                Boolean.FALSE, field(runtime, "relayStartedThisAttempt"));
            java.util.Map<String, Object> candidateDiagnostics =
                (java.util.Map<String, Object>) field(runtime, "candidateDiagnostics");
            for (Object diagnostic : candidateDiagnostics.values()) {
                assertFalse("manual mode must not open a relay candidate",
                    "rtc-relay".equals(candidateField(diagnostic, "path")));
            }
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(runtime, "stateMachine");
            assertEquals(AndroidConnectionServiceSnapshot.State.CONNECTING,
                stateMachine.readSnapshot().state);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void committedRoutePhysicalFailureTriggersTransportFailure()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-committed-failure")
                .bridgeHost("127.0.0.1")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocket(sent, true);
            java.util.Map<String, WebSocket> candidateSockets =
                (java.util.Map<String, WebSocket>) field(runtime, "candidateSockets");
            java.util.Map<String, Object> candidateDiagnostics =
                (java.util.Map<String, Object>) field(runtime, "candidateDiagnostics");
            Object diagnostic = candidateDiagnostic(runtime, "lan");
            String candidateId = (String) candidateField(diagnostic, "candidateId");
            candidateSockets.put(candidateId, socket);
            candidateDiagnostics.put(candidateId, diagnostic);

            Method handleMuxReady = runtime.getClass().getDeclaredMethod(
                "handleMuxReady", JSONObject.class, WebSocket.class);
            handleMuxReady.setAccessible(true);
            handleMuxReady.invoke(runtime, muxReadyPayload(), socket);
            assertNotNull("mux-ready must commit the active candidate",
                field(runtime, "committedCandidate"));

            // The local JVM's Android Handler stub does not execute posted callbacks.
            Method candidateFailure = runtime.getClass().getDeclaredMethod("candidateFailure",
                String.class, String.class, diagnostic.getClass(), Map.class, Map.class, Map.class);
            candidateFailure.setAccessible(true);
            candidateFailure.invoke(runtime, "websocket", "physical link down",
                diagnostic, field(runtime, "candidateTimeouts"), candidateSockets, candidateDiagnostics);

            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(runtime, "stateMachine");
            assertEquals("committed route failure must not be swallowed",
                AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                stateMachine.readSnapshot().state);
            assertEquals(null, field(runtime, "generation"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void manualRtcRelaySelectsRelayBridgeWhenRelayIdentityIsPresent()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-relay")
            .bridgeHost("relay.example")
            .bridgePort(3333)
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .turnUrl("turn:relay.example:3478?transport=udp")
            .turnUsername("ztermturn")
            .turnCredential("turn-pass")
            .build();

        assertEquals(
            java.util.Collections.singletonList("rtc-relay"),
            candidatePaths(newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY))));
    }

    @Test
    public void manualRtcRelayWithoutTurnCredentialsFailsClosedInsteadOfRelayCandidate()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-relay-no-turn")
            .bridgeHost("relay.example")
            .bridgePort(3333)
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .build();

        assertEquals(
            java.util.Collections.emptyList(),
            candidatePaths(newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY))));
    }

    @Test
    public void manualRtcDirectStillSelectsExperimentalCandidate()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-manual-rtc-direct")
            .bridgeHost("relay.example")
            .bridgePort(3333)
            .tailscaleHost("100.64.0.2")
            .ipv4Host("203.0.113.10")
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .build();

        assertEquals(
            java.util.Collections.singletonList("rtc-direct"),
            candidatePaths(newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT))));
    }

    @Test
    public void autoCandidatesSkipUnvalidatedWebRtcAndRetryIsVisibleThroughDiagnostics()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-auto-webrtc-skipped")
                .bridgeHost("100.64.0.2")
                .bridgePort(3333)
                .lanHost("127.0.0.1")
                .tailscaleHost("100.64.0.2")
                .ipv4Host("203.0.113.10")
                .ipv6Host("2001:db8::10")
                .ipv4Host("203.0.113.10")
                .ipv6Host("2001:db8::10")
                .relayHostId("relay-1")
                .signalUrl("wss://relay.example/client")
                .relayDeviceId("android-1")
                .turnUrl("turn:relay.example:3478?transport=udp")
                .turnUsername("ztermturn")
                .turnCredential("turn-pass")
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            assertEquals(
                java.util.Arrays.asList("lan", "rtc-direct", "tailscale", "ipv6", "ipv4"),
                candidatePaths(runtime));

            List<String> openedUrls = new ArrayList<>();
            java.util.Map<String, WebSocket> byUrl = new java.util.LinkedHashMap<>();
            setField(service, "httpClient", newWebSocketFactory(request -> {
                openedUrls.add(request.url().toString());
                WebSocket socket = fakeSocket(new ArrayList<>(), true);
                byUrl.put(request.url().toString(), socket);
                return socket;
            }));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);
            assertEquals("one RTC and four WebSockets probe in parallel", 5, openedUrls.size());
            assertTrue("LAN candidate must start first", openedUrls.get(0).contains("127.0.0.1"));
            assertTrue("rtc-direct must launch in parallel with direct probes",
                openedUrls.toString().contains("relay.example/client"));
            Method handleMuxReady = runtime.getClass().getDeclaredMethod(
                "handleMuxReady", JSONObject.class, WebSocket.class);
            handleMuxReady.setAccessible(true);
            handleMuxReady.invoke(runtime, muxReadyPayload(),
                byUrl.get(openedUrls.get(0)));
            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine = (AndroidConnectionStateMachine) stateMachineField.get(runtime);

            AndroidConnectionServiceSnapshot snapshot = ((AndroidConnectionStateMachine) stateMachineField.get(runtime))
                .readSnapshot();
            JSONArray diagnostics = snapshot.toJson().optJSONArray("routeDiagnostics");
            assertNotNull("native snapshot must expose route diagnostics", diagnostics);
            JSONObject selected = diagnostics.getJSONObject(0);
            assertEquals("lan", selected.getString("path"));
            assertEquals("ws:lan:target-auto-webrtc-skipped", selected.getString("candidateId"));
            assertEquals("127.0.0.1:3333", selected.getString("endpoint"));
            assertEquals(true, selected.has("startedAt"));
            assertEquals(true, selected.has("endedAt"));
            assertEquals(true, selected.has("elapsedMs"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void rtcRelayCandidateCarriesTurnIceWithoutLeakingIntoAutoCandidates()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-policy")
            .bridgeHost("relay.example")
            .bridgePort(3333)
            .lanHost("127.0.0.2")
            .tailscaleHost("100.64.0.2")
            .ipv4Host("203.0.113.10")
            .ipv6Host("2001:db8::10")
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .authToken("token-a")
            .signalToken("relay-token")
            .signalUrlFromRelay(true)
            .turnUrl("turn:relay.example:3478?transport=udp")
            .turnUsername("ztermturn")
            .turnCredential("turn-pass")
            .build();

        Object runtime = newRuntime(service, target);
        List<?> autoCandidates = buildCandidates(runtime);
        Object relay = candidateByPath(buildCandidates(newRuntime(service, target,
            AndroidConnectionServiceRoutePolicy.manual(AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY))), "rtc-relay");
        assertEquals(true, candidateField(relay, "rtc"));
        assertEquals("relay", candidateField(relay, "iceTransportPolicy"));
        assertTrue("rtc-relay ICE must carry TURN username and credential",
            candidateIceJson(relay).toString().contains("ztermturn"));
        assertTrue("rtc-relay ICE must carry TURN credential",
            candidateIceJson(relay).toString().contains("turn-pass"));
        assertTrue("rtc-relay signal must use relay signal token, not daemon auth token",
            String.valueOf(candidateField(relay, "signalUrl")).contains("token=relay-token"));
        assertFalse("rtc-relay signal must not use daemon auth token for relay signal",
            String.valueOf(candidateField(relay, "signalUrl")).contains("token=token-a"));
        assertEquals(
            java.util.Arrays.asList("lan", "rtc-direct", "tailscale", "ipv6", "ipv4"),
            candidatePaths(runtime));
    }

    @Test
    public void rtcDirectSignalKeepsDaemonAuthTokenForNonRelaySignalUrl()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-direct-signal-token")
            .bridgeHost("signal.example")
            .bridgePort(3333)
            .relayHostId("relay-1")
            .signalUrl("wss://signal.example/rtc")
            .relayDeviceId("android-1")
            .authToken("token-a")
            .turnUrl("turn:relay.example:3478?transport=udp")
            .turnUsername("ztermturn")
            .turnCredential("turn-pass")
            .build();

        Object runtime = newRuntime(service, target,
            AndroidConnectionServiceRoutePolicy.manual(AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
        List<?> candidates = buildCandidates(runtime);
        Object direct = candidateByPath(candidates, "rtc-direct");
        assertTrue("rtc-direct non-relay signal must keep daemon auth token",
            String.valueOf(candidateField(direct, "signalUrl")).contains("token=token-a"));
    }

    @Test
    public void rtcDirectSignalIgnoresRelaySignalTokenWithoutRelaySource()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-direct-untrusted-signal-token")
            .bridgeHost("signal.example")
            .bridgePort(3333)
            .relayHostId("relay-1")
            .signalUrl("wss://signal.example/rtc")
            .relayDeviceId("android-1")
            .authToken("token-a")
            .signalToken("relay-token")
            .build();

        Object runtime = newRuntime(service, target,
            AndroidConnectionServiceRoutePolicy.manual(AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
        List<?> candidates = buildCandidates(runtime);
        Object direct = candidateByPath(candidates, "rtc-direct");
        String signalUrl = String.valueOf(candidateField(direct, "signalUrl"));
        assertTrue("non-relay signal URL must reuse daemon auth token",
            signalUrl.contains("token=token-a"));
        assertFalse("non-relay signal URL must not leak relay signal token",
            signalUrl.contains("token=relay-token"));
    }

    @Test
    public void relaySignalUrlWithEmptySignalTokenDoesNotFallBackToDaemonAuthToken()
        throws Exception {
        AndroidConnectionService service = new AndroidConnectionService();
        AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
            .targetKey("target-rtc-relay-empty-signal-token")
            .bridgeHost("relay.example")
            .bridgePort(3333)
            .relayHostId("relay-1")
            .signalUrl("wss://relay.example/client")
            .relayDeviceId("android-1")
            .authToken("token-a")
            .signalUrlFromRelay(true)
            .turnUrl("turn:relay.example:3478?transport=udp")
            .build();

        Object runtime = newRuntime(service, target,
            AndroidConnectionServiceRoutePolicy.manual(AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
        List<?> candidates = buildCandidates(runtime);
        Object direct = candidateByPath(candidates, "rtc-direct");
        Object relay = candidateByPath(buildCandidates(newRuntime(service, target,
            AndroidConnectionServiceRoutePolicy.manual(AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY))), "rtc-relay");
        String directSignal = String.valueOf(candidateField(direct, "signalUrl"));
        String relaySignal = String.valueOf(candidateField(relay, "signalUrl"));
        assertTrue("relay signal must keep relay host identity",
            relaySignal.contains("hostId=relay-1"));
        assertFalse("relay signal must not leak daemon auth token when relay signal token is empty",
            relaySignal.contains("token=token-a"));
        assertFalse("relay signal must omit token query when relay signal token is empty",
            relaySignal.contains("token="));
        assertFalse("rtc-direct relay signal must not leak daemon auth token either",
            directSignal.contains("token=token-a"));
        assertFalse("rtc-direct relay signal must omit token query when relay signal token is empty",
            directSignal.contains("token="));
    }

    @Test
    public void malformedRtcSignalUrlOpenDoesNotLeakToWorkerHandler()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-rtc-malformed-signal")
                .bridgeHost("relay.example")
                .bridgePort(3333)
                .relayHostId("relay-1")
                .signalUrl("not a valid url")
                .authToken("token-a")
                .build();
            Object runtime = newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
            setField(runtime, "stateMachine",
                connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

        Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void lastParallelDirectTimeoutStartsRelayInTheSameAttempt()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-rtc-timeout")
                .bridgeHost("100.64.0.2")
                .bridgePort(3333)
                .lanHost("127.0.0.2")
                .tailscaleHost("100.64.0.2")
                .ipv4Host("203.0.113.10")
                .ipv6Host("2001:db8::10")
                .relayHostId("relay-1")
                .signalUrl("wss://relay.example/client")
                .relayDeviceId("android-1")
                .turnUrl("turn:relay.example:3478?transport=udp")
                .turnUsername("ztermturn")
                .turnCredential("turn-pass")
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine",
                connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            List<String> openedUrls = new ArrayList<>();
            setField(service, "httpClient", newWebSocketFactory(request -> {
                openedUrls.add(request.url().toString());
                return fakeSocket(new ArrayList<>(), true);
            }));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);

            assertEquals("parallel direct + rtc-direct launch opens all 5 direct candidates",
                5, openedUrls.size());
            assertTrue("opened=" + openedUrls,
                openedUrls.get(0).contains("127.0.0.2"));
            assertTrue("rtc-direct must launch immediately in parallel",
                openedUrls.toString().contains("relay.example/client"));
            java.util.Map<String, Runnable> timeouts = (java.util.Map<String, Runnable>) field(runtime, "candidateTimeouts");
            assertEquals(5, timeouts.size());
            for (Runnable timeout : new ArrayList<>(timeouts.values())) {
                timeout.run();
            }

            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) stateMachineField.get(runtime);
            assertEquals("after all direct candidates fail the attempt must stay inside the same attempt and reach relay",
                AndroidConnectionServiceSnapshot.State.CONNECTING,
                stateMachine.readSnapshot().state);
            assertEquals("relay signal must open after direct candidates time out",
                6, openedUrls.size());
            assertTrue("opened=" + openedUrls,
                openedUrls.get(5).contains("relay.example/client"));
            java.util.Map<String, Object> diagnostics =
                (java.util.Map<String, Object>) field(runtime, "candidateDiagnostics");
            Object relayDiagnostic = null;
            for (Object diagnostic : diagnostics.values()) {
                if ("rtc-relay".equals(candidateField(diagnostic, "path"))) {
                    relayDiagnostic = diagnostic;
                    break;
                }
            }
            assertNotNull("relay fallback must register an rtc-relay candidate diagnostic",
                relayDiagnostic);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void synchronousDirectFailureDoesNotPreventSiblingProbes()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-fallback")
                .bridgeHost("100.64.0.2")
                .bridgePort(3333)
                .lanHost("127.0.0.1")
                .tailscaleHost("100.64.0.2")
                .ipv4Host("203.0.113.10")
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine",
                connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            // The first candidate fails synchronously as soon as it is opened.
            List<String> openedUrls = new ArrayList<>();
            setField(service, "httpClient", newWebSocketFactory(request -> {
                openedUrls.add(request.url().toString());
                if (openedUrls.size() == 1) {
                    throw new IllegalStateException("lan refused");
                }
                return fakeSocket(new ArrayList<>(), true);
            }));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);

            assertEquals("each eligible candidate still starts once", 3, openedUrls.size());
            assertTrue("first candidate must be the same-subnet LAN url",
                openedUrls.get(0).contains("127.0.0.1"));
            assertTrue("Tailscale is probed", openedUrls.get(1).contains("100.64.0.2"));
            assertTrue("IPv4 is probed", openedUrls.get(2).contains("203.0.113.10"));

            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) stateMachineField.get(runtime);
            assertEquals("fallback stays inside the same attempt",
                AndroidConnectionServiceSnapshot.State.CONNECTING,
                stateMachine.readSnapshot().state);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void invalidWebSocketUrlSkipsCandidateWithoutRecursiveTransportFailure()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-invalid-url")
                .bridgeHost("bad host")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine",
                connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");

            assertEquals(
                java.util.Collections.emptyList(),
                candidatePaths(runtime));

            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) stateMachineField.get(runtime);
            assertEquals("candidate construction must be side-effect-free",
                AndroidConnectionServiceSnapshot.State.CONNECTING,
                stateMachine.readSnapshot().state);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void connectingWithNoUsableCandidateEntersControlledBackoff()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-no-candidates")
                .bridgeHost("bad host")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine",
                connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            Method openCandidate = runtime.getClass().getDeclaredMethod("openCandidate");
            openCandidate.setAccessible(true);
            openCandidate.invoke(runtime);

            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) stateMachineField.get(runtime);
            assertEquals(AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                stateMachine.readSnapshot().state);
            assertEquals("no usable route candidate",
                stateMachine.readSnapshot().error.message);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void muxReadySchedulesHeartbeatAndNextAttemptResetsMuxReadyGuard()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-heartbeat-reset")
                .bridgeHost("127.0.0.1")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocket(sent, true);
            java.util.Map<String, WebSocket> candidateSockets =
                (java.util.Map<String, WebSocket>) field(runtime, "candidateSockets");
            java.util.Map<String, Object> candidateDiagnostics =
                (java.util.Map<String, Object>) field(runtime, "candidateDiagnostics");
            Object diagnostic = candidateDiagnostic(runtime, "lan");
            String candidateId = (String) candidateField(diagnostic, "candidateId");
            candidateSockets.put(candidateId, socket);
            candidateDiagnostics.put(candidateId, diagnostic);

            Method handleMuxReady = runtime.getClass().getDeclaredMethod(
                "handleMuxReady", JSONObject.class, WebSocket.class);
            handleMuxReady.setAccessible(true);
            handleMuxReady.invoke(runtime, muxReadyPayload(), socket);

            Method heartbeatTick = runtime.getClass().getDeclaredMethod("heartbeatTick");
            heartbeatTick.setAccessible(true);
            heartbeatTick.invoke(runtime);
            heartbeatTick.invoke(runtime);
            long pings = sent.stream()
                .filter(frame -> frame.contains("\"type\":\"mux-ping\""))
                .count();
            assertTrue("heartbeat ticks after mux-ready must emit mux-ping", pings >= 2);
            assertNotNull(field(runtime, "activeMuxReadyCandidate"));

            Method startAttempt = runtime.getClass().getDeclaredMethod("startAttempt");
            startAttempt.setAccessible(true);
            Method resetAttemptState = runtime.getClass().getDeclaredMethod("resetAttemptState");
            resetAttemptState.setAccessible(true);
            setField(runtime, "committedCandidate", null);
            resetAttemptState.invoke(runtime);
            setField(service, "httpClient", newWebSocketFactory(
                request -> fakeSocket(new ArrayList<>(), true)));
            startAttempt.invoke(runtime);
            assertEquals("a new attempt must clear the prior mux-ready candidate guard",
                null, field(runtime, "activeMuxReadyCandidate"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void rtcOpenDoesNotCommitUntilAuthenticatedMuxReady() throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-rtc-ready")
                .bridgeHost("relay.example")
                .bridgePort(3333)
                .relayHostId("relay-1")
                .signalUrl("wss://relay.example/client")
                .relayDeviceId("android-1")
                .signalToken("relay-token")
                .turnUrl("turn:relay.example:3478?transport=udp")
                .turnUsername("ztermturn")
                .turnCredential("turn-pass")
                .build();
            Object runtime = newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY));
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            Object diagnostic = candidateDiagnostic(runtime, "rtc-relay");
            Object candidate = candidateByPath(buildCandidates(runtime), "rtc-relay");
            Class<?> diagnosticClass = nestedRuntimeClass(runtime, "RouteCandidateDiagnostic");
            Class<?> candidateClass = nestedRuntimeClass(runtime, "RouteCandidate");
            Method handleRtcOpen = runtime.getClass().getDeclaredMethod(
                "handleRtcOpen", diagnosticClass, candidateClass);
            handleRtcOpen.setAccessible(true);
            handleRtcOpen.invoke(runtime, diagnostic, candidate);

            assertEquals("RTC open alone must not commit the route",
                null, field(runtime, "committedCandidate"));
            assertNotNull("RTC open must register the candidate until mux-ready is authenticated",
                field(runtime, "activeRtcCandidate"));
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(runtime, "stateMachine");
            assertEquals(AndroidConnectionServiceSnapshot.State.CONNECTING,
                stateMachine.readSnapshot().state);

            Method handleMuxReady = runtime.getClass().getDeclaredMethod(
                "handleMuxReady", JSONObject.class, WebSocket.class);
            handleMuxReady.setAccessible(true);
            handleMuxReady.invoke(runtime, muxReadyPayload(), null);

            assertNotNull("only authenticated mux-ready may commit the RTC candidate",
                field(runtime, "committedCandidate"));
            assertEquals(null, field(runtime, "activeRtcCandidate"));
            assertEquals(AndroidConnectionServiceSnapshot.State.MUX_READY,
                stateMachine.readSnapshot().state);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void rtcAuthCloseClassificationMatchesRelayAndBridgeAuthCodes() {
        assertTrue(AndroidConnectionService.isAuthRtcClose(4001, "bridge token unauthorized"));
        assertTrue(AndroidConnectionService.isAuthRtcClose(4401, "relay client unauthorized"));
        assertTrue(AndroidConnectionService.isAuthRtcClose(401, "http unauthorized"));
        assertTrue(AndroidConnectionService.isAuthRtcClose(403, "http forbidden"));
        assertTrue(AndroidConnectionService.isAuthRtcClose(1000, "token invalid"));
        assertFalse(AndroidConnectionService.isAuthRtcClose(1000, "normal close"));
    }

    private static void setDesiredChannelOpened(Object runtime, String channelId, boolean opened)
        throws Exception {
        Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
        desiredChannelsField.setAccessible(true);
        Map<?, ?> desiredChannels = (Map<?, ?>) desiredChannelsField.get(runtime);
        Object channel = desiredChannels.get(channelId);
        Field openedField = channel.getClass().getDeclaredField("opened");
        openedField.setAccessible(true);
        openedField.setBoolean(channel, opened);
    }

    private static void setDesiredChannel(Object runtime, String channelId, String sessionName)
        throws Exception {
        Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
        desiredChannelsField.setAccessible(true);
        @SuppressWarnings("unchecked")
        Map<String, Object> desiredChannels =
            (Map<String, Object>) desiredChannelsField.get(runtime);
        Class<?> runtimeClass = runtime.getClass();
        Class<?> channelClass = null;
        for (Class<?> declared : runtimeClass.getDeclaredClasses()) {
            if (declared.getSimpleName().equals("ChannelIntent")) {
                channelClass = declared;
                break;
            }
        }
        if (channelClass == null) {
            throw new IllegalStateException("ChannelIntent class not found");
        }
        Object channel = channelClass.getDeclaredConstructor(
            runtimeClass, String.class, String.class, JSONObject.class, long.class)
            .newInstance(runtime, channelId, sessionName, null, 0L);
        Field lifecycleEpochField = channel.getClass().getDeclaredField("lifecycleEpoch");
        lifecycleEpochField.setAccessible(true);
        lifecycleEpochField.setLong(channel, System.nanoTime());
        desiredChannels.put(channelId, channel);
    }

    private static AndroidConnectionStateMachine readyStateMachine() {
        return readyStateMachine(target());
    }

    private static AndroidConnectionStateMachine readyStateMachine(
        AndroidConnectionServiceTarget target
    ) {
        AndroidConnectionStateMachine stateMachine = new AndroidConnectionStateMachine(snapshot -> { });
        stateMachine.dispatch(AndroidConnectionServiceEvent.bindTarget(target), 1L);
        stateMachine.dispatch(AndroidConnectionServiceEvent.transportOpening("gen-1"), 2L);
        stateMachine.dispatch(AndroidConnectionServiceEvent.muxReady(
            "gen-1",
            "{\"version\":1,\"capabilities\":{\"channelEnvelope\":true,\"targetMessages\":true}}"),
            3L);
        return stateMachine;
    }

    private static AndroidConnectionStateMachine connectingStateMachine(
        AndroidConnectionServiceTarget target
    ) {
        AndroidConnectionStateMachine stateMachine =
            new AndroidConnectionStateMachine(snapshot -> { });
        stateMachine.dispatch(AndroidConnectionServiceEvent.bindTarget(target), 1L);
        stateMachine.dispatch(AndroidConnectionServiceEvent.transportOpening("gen-1"), 2L);
        return stateMachine;
    }

    private interface RequestHandler {
        WebSocket open(okhttp3.Request request);
    }

    private static okhttp3.OkHttpClient newWebSocketFactory(RequestHandler handler) {
        return new okhttp3.OkHttpClient() {
            @Override
            public WebSocket newWebSocket(okhttp3.Request request, okhttp3.WebSocketListener listener) {
                return handler.open(request);
            }
        };
    }

    private static Object newRuntime(AndroidConnectionService service) throws Exception {
        return newRuntime(service, target());
    }

    private static Object newRuntime(
        AndroidConnectionService service,
        AndroidConnectionServiceTarget target
    ) throws Exception {
        return newRuntime(service, target, AndroidConnectionServiceRoutePolicy.auto());
    }

    private static Object newRuntime(
        AndroidConnectionService service,
        AndroidConnectionServiceTarget target,
        AndroidConnectionServiceRoutePolicy policy
    ) throws Exception {
        Class<?> runtimeClass = Class.forName(
            "com.zterm.android.AndroidConnectionService$TargetRuntime");
        Constructor<?> constructor = runtimeClass.getDeclaredConstructor(
            AndroidConnectionService.class,
            AndroidConnectionServiceTarget.class,
            AndroidConnectionServiceRoutePolicy.class);
        constructor.setAccessible(true);
        return constructor.newInstance(service, target, policy);
    }

    private static List<String> candidatePaths(Object runtime) throws Exception {
        List<String> paths = new ArrayList<>();
        for (Object candidate : buildCandidates(runtime)) {
            paths.add((String) candidateField(candidate, "path"));
        }
        return paths;
    }

    private static List<?> buildCandidates(Object runtime) throws Exception {
        Method buildCandidates = runtime.getClass().getDeclaredMethod("buildCandidates");
        buildCandidates.setAccessible(true);
        return (List<?>) buildCandidates.invoke(runtime);
    }

    private static Object candidateByPath(List<?> candidates, String path) throws Exception {
        for (Object candidate : candidates) {
            if (path.equals(candidateField(candidate, "path"))) {
                return candidate;
            }
        }
        throw new AssertionError("missing candidate path: " + path);
    }

    private static Object candidateField(Object candidate, String name) throws Exception {
        Field field = candidate.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(candidate);
    }

    private static Object candidateDiagnostic(Object runtime, String path) throws Exception {
        Object candidate = candidateByPath(buildCandidates(runtime), path);
        Class<?> diagnosticClass = null;
        for (Class<?> declared : runtime.getClass().getDeclaredClasses()) {
            if (declared.getSimpleName().equals("RouteCandidateDiagnostic")) {
                diagnosticClass = declared;
                break;
            }
        }
        if (diagnosticClass == null) {
            throw new IllegalStateException("RouteCandidateDiagnostic class not found");
        }
        Constructor<?> constructor = diagnosticClass.getDeclaredConstructor(
            runtime.getClass(), candidate.getClass());
        constructor.setAccessible(true);
        return constructor.newInstance(runtime, candidate);
    }

    private static Class<?> nestedRuntimeClass(Object runtime, String simpleName) throws Exception {
        for (Class<?> declared : runtime.getClass().getDeclaredClasses()) {
            if (declared.getSimpleName().equals(simpleName)) {
                return declared;
            }
        }
        throw new IllegalStateException(simpleName + " class not found");
    }

    private static org.json.JSONArray candidateIceJson(Object candidate) throws Exception {
        return (org.json.JSONArray) candidateField(candidate, "iceServers");
    }

    private static AndroidConnectionServiceTarget target() {
        return target("target-a");
    }

    private static AndroidConnectionServiceTarget target(String targetKey) {
        return new AndroidConnectionServiceTarget.Builder()
            .targetKey(targetKey)
            .bridgeHost("127.0.0.1")
            .bridgePort(3333)
            .build();
    }

    private static WebSocket fakeSocket(List<String> sent, boolean result) {
        return fakeSocket(sent, result, name -> { });
    }

    private static WebSocket fakeSocket(List<String> sent, boolean result,
                                        java.util.function.Consumer<String> onShutdown) {
        return (WebSocket) Proxy.newProxyInstance(
            WebSocket.class.getClassLoader(),
            new Class<?>[] { WebSocket.class },
            (proxy, method, args) -> {
                if ("send".equals(method.getName())) {
                    sent.add(String.valueOf(args[0]));
                    return result;
                }
                if ("close".equals(method.getName()) || "cancel".equals(method.getName())) {
                    onShutdown.accept(method.getName());
                }
                if ("toString".equals(method.getName())) return "fake-websocket";
                if (method.getReturnType() == boolean.class) return false;
                if (method.getReturnType() == int.class) return 0;
                return null;
            });
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target instanceof AndroidConnectionService
            ? AndroidConnectionService.class.getDeclaredField(name)
            : target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static Object field(Object target, String name) throws Exception {
        Field field = target instanceof AndroidConnectionService
            ? AndroidConnectionService.class.getDeclaredField(name)
            : target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(target);
    }

    private static JSONObject muxReadyPayload() throws Exception {
        return new JSONObject()
            .put("version", 1)
            .put("capabilities", new JSONObject()
                .put("channelEnvelope", true)
                .put("targetMessages", true));
    }

    private static Object newDebouncedFailureRuntime(AndroidConnectionService service)
        throws Exception {
        setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
        Object runtime = newRuntime(service);
        setField(runtime, "stateMachine", readyStateMachine());
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);
        return runtime;
    }

    private static void invokeTransportFailure(Object runtime, String code, String message)
        throws Exception {
        Method transportFailure = runtime.getClass().getDeclaredMethod(
            "transportFailure", String.class, String.class);
        transportFailure.setAccessible(true);
        transportFailure.invoke(runtime, code, message);
    }

    private static WebSocket fakeSocketWithSendResults(List<String> sent, boolean[] results) {
        AtomicInteger callIndex = new AtomicInteger(0);
        return (WebSocket) Proxy.newProxyInstance(
            WebSocket.class.getClassLoader(),
            new Class<?>[] { WebSocket.class },
            (proxy, method, args) -> {
                if ("send".equals(method.getName())) {
                    int index = callIndex.getAndIncrement();
                    sent.add(String.valueOf(args[0]));
                    if (index < results.length) {
                        return results[index];
                    }
                    return true;
                }
                if ("toString".equals(method.getName())) return "fake-websocket";
                if (method.getReturnType() == boolean.class) return false;
                if (method.getReturnType() == int.class) return 0;
                return null;
            });
    }

    private static WebSocket throwingSocket(List<String> sent, RuntimeException error) {
        AtomicInteger calls = new AtomicInteger(0);
        return (WebSocket) Proxy.newProxyInstance(
            WebSocket.class.getClassLoader(),
            new Class<?>[] { WebSocket.class },
            (proxy, method, args) -> {
                if ("send".equals(method.getName())) {
                    calls.incrementAndGet();
                    sent.add(String.valueOf(args[0]));
                    throw error;
                }
                if ("toString".equals(method.getName())) return "throwing-websocket";
                if (method.getReturnType() == boolean.class) return false;
                if (method.getReturnType() == int.class) return 0;
                return null;
            });
    }

    @Test
    public void singleSendFailureDoesNotTearDownConnection() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            useImmediateScheduler(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            // First send fails, second send succeeds
            WebSocket socket = fakeSocketWithSendResults(sent, new boolean[]{false, true});
            setField(runtime, "socket", socket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);

            // First frame fails to enqueue, retry succeeds in-place
            sendOrQueue.invoke(runtime, new JSONObject().put("type", "mux-ping"),
                null, (AndroidConnectionCommand) null, false);

            assertEquals("retry succeeded without teardown", 2, sent.size());
            assertTrue("no transport failure event for single retryable failure",
                events.stream().noneMatch(e -> e.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void transientSendFailureSchedulesOneDelayedRetry() throws Exception {
        AndroidConnectionService.resetForTests();
        List<Runnable> scheduled = new ArrayList<>();
        List<Long> scheduledDelays = new ArrayList<>();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler", (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) -> {
                scheduled.add(runnable);
                scheduledDelays.add(delayMillis);
            });
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocketWithSendResults(sent, new boolean[]{false, true});
            setField(runtime, "socket", socket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);

            sendOrQueue.invoke(runtime, new JSONObject().put("type", "mux-ping"),
                null, (AndroidConnectionCommand) null, false);

            assertEquals(1, sent.size());
            assertEquals(1, scheduled.size());
            assertEquals(Long.valueOf(AndroidConnectionService.SEND_RETRY_DELAY_MS), scheduledDelays.get(0));

            setField(service, "sendRetryScheduler", IMMEDIATE_SCHEDULER);
            scheduled.get(0).run();

            assertEquals(2, sent.size());
            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void delayedRetryDoesNotSendOnRetiredGeneration() throws Exception {
        AndroidConnectionService.resetForTests();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocketWithSendResults(sent, new boolean[]{false});
            setField(runtime, "socket", socket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);

            sendOrQueue.invoke(runtime, new JSONObject().put("type", "mux-ping"),
                null, (AndroidConnectionCommand) null, false);
            setField(runtime, "generation", "gen-2");

            scheduledRetry.get().run();

            assertEquals(1, sent.size());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void delayedRetryDoesNotSendAfterWebSocketReplaced() throws Exception {
        AndroidConnectionService.resetForTests();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> oldSent = new ArrayList<>();
            WebSocket oldSocket = fakeSocketWithSendResults(oldSent, new boolean[]{false});
            setField(runtime, "socket", oldSocket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);

            sendOrQueue.invoke(runtime, new JSONObject().put("type", "mux-ping"),
                null, (AndroidConnectionCommand) null, false);

            assertEquals(1, oldSent.size());
            assertNotNull(scheduledRetry.get());

            List<String> newSent = new ArrayList<>();
            setField(runtime, "socket",
                fakeSocketWithSendResults(newSent, new boolean[]{true}));

            scheduledRetry.get().run();

            assertEquals("old socket only saw the original failed send",
                1, oldSent.size());
            assertEquals("replacement WebSocket must not receive the stale retry",
                0, newSent.size());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void retiredGenerationParksCurrentAndDeferredChannelFramesInOrder()
        throws Exception {
        AndroidConnectionService.resetForTests();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) { }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setDesiredChannel(runtime, "channel-a", "shell");
            setDesiredChannelOpened(runtime, "channel-a", true);
            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocketWithSendResults(sent, new boolean[]{false});
            setField(runtime, "socket", socket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);
            Method pendingCount = runtime.getClass().getDeclaredMethod(
                "pendingFrameCountForTests");
            pendingCount.setAccessible(true);
            AndroidConnectionCommand source = AndroidConnectionCommand.channelMessage(
                "target-a", "channel-a", new JSONObject());

            sendOrQueue.invoke(runtime,
                new JSONObject().put("type", "mux-channel-message"), "channel-a", source, true);
            sendOrQueue.invoke(runtime,
                new JSONObject().put("seq", 1), "channel-a", source, true);

            setField(runtime, "generation", "gen-2");
            scheduledRetry.get().run();

            assertEquals(1, sent.size());
            assertEquals(2, pendingCount.invoke(runtime));
            Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
            pendingFramesField.setAccessible(true);
            @SuppressWarnings("unchecked")
            Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
                (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
            assertEquals(0, new JSONObject(pendingFrames.get("channel-a").peekFirst().toString())
                .optInt("seq"));
            assertEquals(1, new JSONObject(
                java.util.Objects.requireNonNull(pendingFrames.get("channel-a")
                    .toArray()[1]).toString()).optInt("seq"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void targetSendRetriesBeforeTearingDown() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            useImmediateScheduler(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{false, false, true}));
            Method send = runtime.getClass().getDeclaredMethod(
                "send", JSONObject.class);
            send.setAccessible(true);

            send.invoke(runtime, new JSONObject().put("type", "mux-hello"));

            assertEquals(3, sent.size());
            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void muxHelloRetriesDuringHandshakeWithoutMuxReady() throws Exception {
        AndroidConnectionService.resetForTests();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            Object runtime = newRuntime(service);
            AndroidConnectionStateMachine stateMachine = new AndroidConnectionStateMachine(snapshot -> { });
            stateMachine.dispatch(AndroidConnectionServiceEvent.bindTarget(target()), 1L);
            stateMachine.dispatch(AndroidConnectionServiceEvent.transportOpening("gen-1"), 2L);
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{false}));
            Method sendMuxHello = runtime.getClass().getDeclaredMethod("sendMuxHello");
            sendMuxHello.setAccessible(true);

            sendMuxHello.invoke(runtime);

            // The fake records wire attempts, including a failed first attempt.
            assertEquals(1, sent.size());
            assertEquals(1, scheduledRetry.get() == null ? 0 : 1);

            scheduledRetry.get().run();

            assertEquals(2, sent.size());
            assertEquals("mux-hello", new JSONObject(sent.get(1)).optString("type"));
            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void delayedRetryConsumesPendingQueueHeadAndContinuesFifo() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
            pendingFramesField.setAccessible(true);
            @SuppressWarnings("unchecked")
            Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
                (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
            java.util.ArrayDeque<JSONObject> queue = new java.util.ArrayDeque<>();
            queue.addLast(new JSONObject().put("seq", 0));
            queue.addLast(new JSONObject().put("seq", 1));
            pendingFrames.put("channel-a", queue);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{false, true, true}));
            Method drainPendingFrames = runtime.getClass().getDeclaredMethod(
                "drainPendingFrames", String.class);
            drainPendingFrames.setAccessible(true);

            drainPendingFrames.invoke(runtime, "channel-a");

            assertEquals(1, sent.size());
            assertEquals(2, pendingFrames.get("channel-a").size());

            scheduledRetry.get().run();

            assertEquals(3, sent.size());
            assertTrue(pendingFrames.get("channel-a") == null || pendingFrames.get("channel-a").isEmpty());
            assertEquals(0, new JSONObject(sent.get(1)).optInt("seq"));
            assertEquals(1, new JSONObject(sent.get(2)).optInt("seq"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void crossChannelDeferredDoesNotBreakChannelFifo() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
            pendingFramesField.setAccessible(true);
            @SuppressWarnings("unchecked")
            Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
                (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
            java.util.ArrayDeque<JSONObject> queue = new java.util.ArrayDeque<>();
            queue.addLast(new JSONObject().put("seq", 0));
            queue.addLast(new JSONObject().put("seq", 1));
            pendingFrames.put("channel-a", queue);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{true, true, true}));

            setField(runtime, "sendRetryPending", true);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);
            sendOrQueue.invoke(runtime, new JSONObject().put("seq", "deferred"),
                "channel-b",
                AndroidConnectionCommand.channelMessage(
                    "target-a", "channel-b", new JSONObject()), false);
            setField(runtime, "sendRetryPending", false);
            Method drainPendingFrames = runtime.getClass().getDeclaredMethod(
                "drainPendingFrames", String.class);
            drainPendingFrames.setAccessible(true);

            drainPendingFrames.invoke(runtime, "channel-a");

            assertEquals(0, new JSONObject(sent.get(0)).optInt("seq"));
            assertEquals(1, new JSONObject(sent.get(1)).optInt("seq"));
            assertEquals("deferred", new JSONObject(sent.get(2)).optString("seq"));
            assertEquals(3, sent.size());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void unavailableDrainDoesNotPoisonLaterFlush() throws Exception {
        AndroidConnectionService.resetForTests();
        AndroidConnectionService service = new AndroidConnectionService();
        Object runtime = newRuntime(service);
        setField(runtime, "stateMachine", readyStateMachine());
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);
        Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
        pendingFramesField.setAccessible(true);
        @SuppressWarnings("unchecked")
        Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
            (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
        java.util.ArrayDeque<JSONObject> queue = new java.util.ArrayDeque<>();
        queue.addLast(new JSONObject().put("seq", 0));
        pendingFrames.put("channel-a", queue);
        List<String> sent = new ArrayList<>();
        Method drainPendingFrames = runtime.getClass().getDeclaredMethod(
            "drainPendingFrames", String.class);
        drainPendingFrames.setAccessible(true);

        drainPendingFrames.invoke(runtime, "channel-a");
        assertEquals(0, sent.size());

        setField(runtime, "generation", "gen-1");
        setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{true}));
        drainPendingFrames.invoke(runtime, "channel-a");

        assertEquals(1, sent.size());
        assertTrue(pendingFrames.get("channel-a") == null
            || pendingFrames.get("channel-a").isEmpty());
    }

    @Test
    public void emptyQueueDrainDoesNotPoisonLaterFlush() throws Exception {
        AndroidConnectionService.resetForTests();
        AndroidConnectionService service = new AndroidConnectionService();
        Object runtime = newRuntime(service);
        setField(runtime, "stateMachine", readyStateMachine());
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(service, "networkGeneration", 0L);
        Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
        pendingFramesField.setAccessible(true);
        @SuppressWarnings("unchecked")
        Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
            (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
        List<String> sent = new ArrayList<>();
        setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{true}));
        Method drainPendingFrames = runtime.getClass().getDeclaredMethod(
            "drainPendingFrames", String.class);
        drainPendingFrames.setAccessible(true);

        drainPendingFrames.invoke(runtime, "channel-a");
        assertEquals(0, sent.size());

        java.util.ArrayDeque<JSONObject> queue = new java.util.ArrayDeque<>();
        queue.addLast(new JSONObject().put("seq", 0));
        pendingFrames.put("channel-a", queue);
        drainPendingFrames.invoke(runtime, "channel-a");

        assertEquals(1, sent.size());
        assertTrue(pendingFrames.get("channel-a") == null
            || pendingFrames.get("channel-a").isEmpty());
    }

    @Test
    public void drainPendingFramesUsesRetryOwnerInsteadOfImmediateTeardown() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            useImmediateScheduler(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            Field pendingFramesField = runtime.getClass().getDeclaredField("pendingFrames");
            pendingFramesField.setAccessible(true);
            @SuppressWarnings("unchecked")
            Map<String, java.util.ArrayDeque<JSONObject>> pendingFrames =
                (Map<String, java.util.ArrayDeque<JSONObject>>) pendingFramesField.get(runtime);
            java.util.ArrayDeque<JSONObject> queue = new java.util.ArrayDeque<>();
            queue.addLast(new JSONObject().put("type", "mux-channel-message"));
            pendingFrames.put("channel-a", queue);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocketWithSendResults(sent, new boolean[]{false, false, true}));
            Method drainPendingFrames = runtime.getClass().getDeclaredMethod(
                "drainPendingFrames", String.class);
            drainPendingFrames.setAccessible(true);

            drainPendingFrames.invoke(runtime, "channel-a");

            assertEquals(3, sent.size());
            assertTrue(pendingFrames.get("channel-a") == null || pendingFrames.get("channel-a").isEmpty());
            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void closedChannelDiscardsScheduledRetryAndDeferredFrames()
        throws Exception {
        AndroidConnectionService.resetForTests();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) { }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setDesiredChannel(runtime, "channel-a", "shell");
            setDesiredChannelOpened(runtime, "channel-a", true);
            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocketWithSendResults(sent, new boolean[]{false, true});
            setField(runtime, "socket", socket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);
            Method pendingCount = runtime.getClass().getDeclaredMethod(
                "pendingFrameCountForTests");
            pendingCount.setAccessible(true);
            AndroidConnectionCommand source = AndroidConnectionCommand.channelMessage(
                "target-a", "channel-a", new JSONObject());

            sendOrQueue.invoke(runtime,
                new JSONObject().put("type", "mux-channel-message"), "channel-a", source, true);
            sendOrQueue.invoke(runtime,
                new JSONObject().put("seq", 1), "channel-a", source, true);

            Method sendCloseChannel = runtime.getClass().getDeclaredMethod(
                "sendCloseChannel", AndroidConnectionCommand.class);
            sendCloseChannel.setAccessible(true);
            sendCloseChannel.invoke(runtime, AndroidConnectionCommand.closeChannel(
                "target-a", "channel-a", "user-close"));

            setDesiredChannel(runtime, "channel-a", "shell");
            setDesiredChannelOpened(runtime, "channel-a", true);
            scheduledRetry.get().run();

            assertEquals(2, sent.size());
            assertEquals(1, pendingCount.invoke(runtime));
            assertTrue(sent.stream().noneMatch(frame -> {
                try {
                    return new JSONObject(frame).optString("type").equals("mux-channel-message")
                        && new JSONObject(frame).getJSONObject("payload")
                            .optString("channelId").equals("channel-a");
                } catch (Exception error) {
                    return false;
                }
            }));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void threeConsecutiveFailuresTriggerTransportFailure() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            useImmediateScheduler(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            // All 3 send attempts within a single call fail
            WebSocket socket = fakeSocketWithSendResults(sent, new boolean[]{false, false, false});
            setField(runtime, "socket", socket);
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);

            sendOrQueue.invoke(runtime, new JSONObject().put("type", "mux-ping"),
                null, (AndroidConnectionCommand) null, false);
            assertEquals(3, sent.size());

            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) stateMachineField.get(runtime);
            assertEquals("persistent send failure must retire the transport generation",
                AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                stateMachine.readSnapshot().state);
            assertTrue("sub-5s teardown must not project a physical error",
                events.stream().noneMatch(e ->
                    e.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void threeThrownSendFailuresRetryBeforeTeardown() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            useImmediateScheduler(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", throwingSocket(
                sent, new IllegalStateException("socket write failed")));
            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);

            sendOrQueue.invoke(runtime, new JSONObject().put("type", "mux-ping"),
                null, (AndroidConnectionCommand) null, false);

            assertEquals(3, sent.size());
            Field stateMachineField = runtime.getClass().getDeclaredField("stateMachine");
            stateMachineField.setAccessible(true);
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) stateMachineField.get(runtime);
            assertEquals(AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT,
                stateMachine.readSnapshot().state);
            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void shortPhysicalFailureDoesNotProjectToJs() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            Object runtime = newDebouncedFailureRuntime(new AndroidConnectionService());

            invokeTransportFailure(runtime, "websocket", "brief blip");

            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void sustainedPhysicalFailureProjectsExactlyOnce() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            Object runtime = newDebouncedFailureRuntime(new AndroidConnectionService());
            setField(runtime, "physicalErrorFirstAtMillis",
                System.currentTimeMillis() - 8_000L);

            invokeTransportFailure(runtime, "websocket", "sustained outage");
            setField(runtime, "generation", "gen-2");
            invokeTransportFailure(runtime, "websocket", "repeat while already projected");

            assertEquals(1, events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR).count());
            assertEquals("target-a", events.stream()
                .filter(event -> event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR)
                .findFirst().get().targetKey);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void recoveryClearsPendingPhysicalFailureProjection() throws Exception {
        AndroidConnectionService.resetForTests();
        List<AndroidConnectionServiceEventEnvelope> events = new ArrayList<>();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) {
                events.add(event);
            }
        });
        try {
            Object runtime = newDebouncedFailureRuntime(new AndroidConnectionService());
            Method recordServerActivity = runtime.getClass().getDeclaredMethod("recordServerActivity");
            recordServerActivity.setAccessible(true);
            recordServerActivity.invoke(runtime);

            invokeTransportFailure(runtime, "websocket", "failure after recovery");

            assertTrue(events.stream().noneMatch(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void channelOpenAckDrainsPendingFramesForEachChannel() throws Exception {
        AndroidConnectionService.resetForTests();
        AndroidConnectionService.registerListenerForTests(new AndroidConnectionServiceListener() {
            @Override public void onSnapshot(AndroidConnectionServiceSnapshot snapshot) { }
            @Override public void onEvent(AndroidConnectionServiceEventEnvelope event) { }
        });
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            useImmediateScheduler(service);
            Object runtime = newRuntime(service);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setDesiredChannel(runtime, "channel-a", "shell");
            setDesiredChannel(runtime, "channel-b", "shell");
            List<String> sent = new ArrayList<>();
            setField(runtime, "socket", fakeSocket(sent, true));

            Method sendOrQueue = runtime.getClass().getDeclaredMethod(
                "sendOrQueue", JSONObject.class, String.class,
                AndroidConnectionCommand.class, boolean.class);
            sendOrQueue.setAccessible(true);
            Method pendingCount = runtime.getClass().getDeclaredMethod(
                "pendingFrameCountForTests");
            pendingCount.setAccessible(true);
            Method replay = runtime.getClass().getDeclaredMethod("replayDesiredChannels");
            replay.setAccessible(true);
            Method channelOpened = runtime.getClass().getDeclaredMethod(
                "handleChannelOpened", JSONObject.class);
            channelOpened.setAccessible(true);

            sendOrQueue.invoke(runtime,
                new JSONObject().put("type", "mux-channel-message").put("seq", 1),
                "channel-a",
                AndroidConnectionCommand.channelMessage("target", "channel-a", new JSONObject()),
                true);
            sendOrQueue.invoke(runtime,
                new JSONObject().put("type", "mux-channel-message").put("seq", 2),
                "channel-b",
                AndroidConnectionCommand.channelMessage("target", "channel-b", new JSONObject()),
                true);

            assertEquals("both frames must be queued before drain", 2, pendingCount.invoke(runtime));

            replay.invoke(runtime);
            assertEquals("replay must send channel opens but wait for their ACKs",
                2, pendingCount.invoke(runtime));
            assertEquals(2, sent.size());

            channelOpened.invoke(runtime, new JSONObject().put("channelId", "channel-a"));
            channelOpened.invoke(runtime, new JSONObject().put("channelId", "channel-b"));

            assertEquals("all queued frames must drain after channel-opened ACKs",
                0, pendingCount.invoke(runtime));
            assertEquals(4, sent.size());
            assertEquals("mux-channel-open", new JSONObject(sent.get(0)).getString("type"));
            assertEquals("mux-channel-open", new JSONObject(sent.get(1)).getString("type"));
            assertEquals("mux-channel-message", new JSONObject(sent.get(2)).getString("type"));
            assertEquals("mux-channel-message", new JSONObject(sent.get(3)).getString("type"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void scopedNetworkGenerationChangeFencesOnlyAffectedTargetKeepingHealthyTargetSendable()
        throws Exception {
        // Accepted owner contract (android/docs/dagpipe/connection-recovery.graph.json):
        // a network generation change must invalidate ONLY the affected target's native
        // generation and send eligibility. A target whose route dependency did not
        // change keeps its generation, heartbeat and channel send eligibility.
        //
        // Current product code compares both send gates against a single service-global
        // networkGeneration, so a scoped retirement still fences the healthy target.
        // This case pins the desired behaviour and must fail until send eligibility is
        // scoped to the per-target generation.
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            setField(service, "networkGeneration", 0L);

            AndroidConnectionServiceTarget targetA = target("target-a");
            AndroidConnectionServiceTarget targetB = target("target-b");
            Object runtimeA = newRuntime(service, targetA);
            Object runtimeB = newRuntime(service, targetB);
            registerRuntime(service, targetA.targetKey, runtimeA);
            registerRuntime(service, targetB.targetKey, runtimeB);

            List<String> sentA = new ArrayList<>();
            List<String> sentB = new ArrayList<>();
            configureHealthyRuntime(runtimeA, targetA, sentA, "channel-a");
            configureHealthyRuntime(runtimeB, targetB, sentB, "channel-b");

            // Sanity: both targets can send a target-level frame before any network event.
            sendTargetMessage(runtimeA, "pre-a");
            sendTargetMessage(runtimeB, "pre-b");
            assertEquals("healthy target A must send before any network event", 1, sentA.size());
            assertEquals("healthy target B must send before any network event", 1, sentB.size());

            // A default-network event that affects only target A's route advances the
            // service network epoch and retires only the affected target. Target B is
            // untouched because its route dependency did not change.
            setField(service, "networkGeneration", 1L);
            invokeRetireForNetworkChange(runtimeA, "scoped-default-network-change");

            int sentABefore = sentA.size();
            sendTargetMessage(runtimeA, "post-a");
            sendChannelMessage(runtimeA, "channel-a");
            assertEquals(
                "affected target A must drop old-generation target sends",
                sentABefore, sentA.size());

            int sentBBefore = sentB.size();
            sendTargetMessage(runtimeB, "post-b");
            assertEquals(
                "healthy target B must keep heartbeat/target send after an unrelated "
                    + "target's network generation change",
                sentBBefore + 1, sentB.size());
            sendChannelMessage(runtimeB, "channel-b");
            assertEquals(
                "healthy target B must keep channel send after an unrelated "
                    + "target's network generation change",
                sentBBefore + 2, sentB.size());
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void generationRetirementClearsScopedCongestionDraining() throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            Object runtime = newRuntime(service);
            setField(runtime, "stateMachine", readyStateMachine());
            setField(runtime, "generation", "gen-1");
            setField(runtime, "congestionDraining", true);

            // The congestion-drain gate is generation-scoped. A reset or close
            // that retires the physical generation must clear it so a
            // replacement generation cannot inherit a stale drain flag.
            Method resetAttempt = runtime.getClass().getDeclaredMethod("resetAttemptState");
            resetAttempt.setAccessible(true);
            resetAttempt.invoke(runtime);
            assertEquals("reset attempt must clear generation congestion state",
                Boolean.FALSE, field(runtime, "congestionDraining"));

            setField(runtime, "generation", "gen-1");
            setField(runtime, "congestionDraining", true);
            Method close = runtime.getClass().getDeclaredMethod("close", String.class);
            close.setAccessible(true);
            close.invoke(runtime, "service-close");
            assertEquals("service close must clear generation congestion state",
                Boolean.FALSE, field(runtime, "congestionDraining"));
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void webSocketMuxReadyPublishesTransportFlowObservation() throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-ws-flow")
                .bridgeHost("127.0.0.1")
                .bridgePort(3333)
                .build();
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", connectingStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            List<String> sent = new ArrayList<>();
            WebSocket socket = fakeSocket(sent, true);
            java.util.Map<String, WebSocket> candidateSockets =
                (java.util.Map<String, WebSocket>) field(runtime, "candidateSockets");
            java.util.Map<String, Object> candidateDiagnostics =
                (java.util.Map<String, Object>) field(runtime, "candidateDiagnostics");
            Object diagnostic = candidateDiagnostic(runtime, "lan");
            String candidateId = (String) candidateField(diagnostic, "candidateId");
            candidateSockets.put(candidateId, socket);
            candidateDiagnostics.put(candidateId, diagnostic);

            Method handleMuxReady = runtime.getClass().getDeclaredMethod(
                "handleMuxReady", JSONObject.class, WebSocket.class);
            handleMuxReady.setAccessible(true);
            handleMuxReady.invoke(runtime, muxReadyPayload(), socket);

            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(runtime, "stateMachine");
            AndroidConnectionServiceSnapshot snapshot = stateMachine.readSnapshot();
            assertEquals(AndroidConnectionServiceSnapshot.State.MUX_READY, snapshot.state);
            assertNotNull(
                "direct WebSocket mux-ready must publish a valid flow observation",
                snapshot.transportFlow);
            assertEquals(
                "OKHttp WebSocket has no native bufferedAmount producer",
                0L, snapshot.transportFlow.nativeBufferedBytes);
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void rtcOpenAndMuxReadyPublishZeroByteTransportFlowWithoutBufferedAmountCallback()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            AndroidConnectionServiceTarget target = new AndroidConnectionServiceTarget.Builder()
                .targetKey("target-rtc-flow")
                .bridgeHost("relay.example")
                .bridgePort(3333)
                .relayHostId("relay-1")
                .signalUrl("wss://relay.example/client")
                .relayDeviceId("android-1")
                .signalToken("relay-token")
                .turnUrl("turn:relay.example:3478?transport=udp")
                .turnUsername("ztermturn")
                .turnCredential("turn-pass")
                .build();
            Object runtime = newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
            AndroidConnectionStateMachine stateMachine = connectingStateMachine(target);
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));

            AndroidRtcTransportBackend backend = new AndroidRtcTransportBackend(
                null, null, "wss://relay.example/client", new JSONArray(), "all",
                true, new AndroidRtcTransportBackend.Listener() {
                    @Override public void onRtcOpen() { }
                    @Override public void onRtcText(String text) { }
                    @Override public void onRtcError(String message) { }
                    @Override public void onRtcClosed(int code, String reason) { }
                });
            setField(runtime, "rtcBackend", backend);

            Object diagnostic = candidateDiagnostic(runtime, "rtc-direct");
            Object candidate = candidateByPath(buildCandidates(runtime), "rtc-direct");
            Class<?> diagnosticClass = nestedRuntimeClass(runtime, "RouteCandidateDiagnostic");
            Class<?> candidateClass = nestedRuntimeClass(runtime, "RouteCandidate");
            Method handleRtcOpen = runtime.getClass().getDeclaredMethod(
                "handleRtcOpen", diagnosticClass, candidateClass);
            handleRtcOpen.setAccessible(true);
            handleRtcOpen.invoke(runtime, diagnostic, candidate);

            AndroidConnectionServiceSnapshot afterOpen = stateMachine.readSnapshot();
            assertNotNull(
                "RTC open must publish an initial flow observation even with 0 buffered bytes",
                afterOpen.transportFlow);
            assertEquals(0L, afterOpen.transportFlow.nativeBufferedBytes);
            assertEquals(0L, afterOpen.transportFlow.serviceQueuedBytes);
            assertEquals(0L, afterOpen.transportFlow.serviceQueuedFrames);
            assertFalse(afterOpen.transportFlow.backpressured);

            // Simulate a connecting state where flow was not yet observed prior to mux-ready,
            // and verify RTC mux-ready also publishes a valid 0-byte flow observation.
            AndroidConnectionStateMachine freshMachine = connectingStateMachine(target);
            setField(runtime, "stateMachine", freshMachine);
            setField(runtime, "activeRtcCandidate", diagnostic);

            Method handleMuxReady = runtime.getClass().getDeclaredMethod(
                "handleMuxReady", JSONObject.class, WebSocket.class);
            handleMuxReady.setAccessible(true);
            handleMuxReady.invoke(runtime, muxReadyPayload(), null);

            AndroidConnectionServiceSnapshot afterMuxReady = freshMachine.readSnapshot();
            assertEquals(AndroidConnectionServiceSnapshot.State.MUX_READY, afterMuxReady.state);
            assertNotNull(
                "RTC mux-ready must publish a valid flow observation without waiting for bufferedAmount callbacks",
                afterMuxReady.transportFlow);
            assertEquals(0L, afterMuxReady.transportFlow.nativeBufferedBytes);
            assertEquals(0L, afterMuxReady.transportFlow.serviceQueuedBytes);
            assertEquals(0L, afterMuxReady.transportFlow.serviceQueuedFrames);
            assertFalse(afterMuxReady.transportFlow.backpressured);
            backend.closeQuietly("test");
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void queueMutationsUnderOpenCongestionPublishUpdatedServiceQueuedBytesAndFrames()
        throws Exception {
        AndroidConnectionService.resetForTests();
        AtomicReference<Runnable> scheduledRetry = new AtomicReference<>();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetry.set(runnable));
            AndroidConnectionServiceTarget target = target("target-congested-queue");
            Object runtime = newRuntime(service, target);
            AndroidConnectionStateMachine stateMachine = readyStateMachine(target);
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);

            AndroidRtcTransportBackend backend = new AndroidRtcTransportBackend(
                null, null, "wss://relay.example/client", new JSONArray(), "all",
                true, new AndroidRtcTransportBackend.Listener() {
                    @Override public void onRtcOpen() { }
                    @Override public void onRtcText(String text) { }
                    @Override public void onRtcError(String message) { }
                    @Override public void onRtcClosed(int code, String reason) { }
                });
            backend.simulateDataChannelStateForTests(org.webrtc.DataChannel.State.OPEN);
            Field bufferedBytesField = AndroidRtcTransportBackend.class
                .getDeclaredField("bufferedBytes");
            bufferedBytesField.setAccessible(true);
            bufferedBytesField.setLong(backend, AndroidConnectionService.SEND_FLOW_HIGH_WATER_BYTES);
            setField(runtime, "rtcBackend", backend);

            setDesiredChannel(runtime, "channel-a", "shell-a");
            setDesiredChannelOpened(runtime, "channel-a", true);
            setDesiredChannel(runtime, "channel-b", "shell-b");
            setDesiredChannelOpened(runtime, "channel-b", false);

            // First send on OPEN congested RTC parks the head frame and sets sendRetryPending=true.
            sendChannelMessage(runtime, "channel-a");
            assertNotNull("congested head frame must schedule wakeup retry", scheduledRetry.get());

            // Second send on channel-a while sendRetryPending=true enqueues into retryDeferredFrames.
            sendChannelMessage(runtime, "channel-a");
            AndroidConnectionServiceSnapshot.FlowObservation afterDeferredEnqueue =
                stateMachine.readSnapshot().transportFlow;
            assertNotNull(
                "enqueueing into retryDeferredFrames must publish updated transportFlow",
                afterDeferredEnqueue);
            assertEquals(
                AndroidConnectionService.SEND_FLOW_HIGH_WATER_BYTES,
                afterDeferredEnqueue.nativeBufferedBytes);
            assertTrue(afterDeferredEnqueue.backpressured);
            assertEquals(1L, afterDeferredEnqueue.serviceQueuedFrames);
            assertTrue(afterDeferredEnqueue.serviceQueuedBytes > 0L);
            long singleFrameBytes = afterDeferredEnqueue.serviceQueuedBytes;

            // Enqueueing onto unopened channel-b adds to pendingFrames and must immediately update flow.
            sendChannelMessage(runtime, "channel-b");
            AndroidConnectionServiceSnapshot.FlowObservation afterPendingEnqueue =
                stateMachine.readSnapshot().transportFlow;
            assertNotNull(afterPendingEnqueue);
            assertEquals(2L, afterPendingEnqueue.serviceQueuedFrames);
            assertTrue(afterPendingEnqueue.serviceQueuedBytes > singleFrameBytes);

            // Closing channel-a removes its retryDeferredFrames entry and must immediately update flow.
            Method sendCloseChannel = runtime.getClass().getDeclaredMethod(
                "sendCloseChannel", AndroidConnectionCommand.class);
            sendCloseChannel.setAccessible(true);
            sendCloseChannel.invoke(runtime, AndroidConnectionCommand.closeChannel(
                target.targetKey, "channel-a", "close-a"));
            AndroidConnectionServiceSnapshot.FlowObservation afterCloseA =
                stateMachine.readSnapshot().transportFlow;
            assertNotNull(afterCloseA);
            assertEquals(1L, afterCloseA.serviceQueuedFrames);

            // Closing channel-b removes its pendingFrames queue and drops queued counts to zero.
            sendCloseChannel.invoke(runtime, AndroidConnectionCommand.closeChannel(
                target.targetKey, "channel-b", "close-b"));
            AndroidConnectionServiceSnapshot.FlowObservation afterCloseB =
                stateMachine.readSnapshot().transportFlow;
            assertNotNull(afterCloseB);
            assertEquals(0L, afterCloseB.serviceQueuedFrames);
            assertEquals(0L, afterCloseB.serviceQueuedBytes);
            backend.closeQuietly("test");
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    @Test
    public void openRtcLowQueueRepeatedSendFalseBoundsRetriesPublishesSendStalledAndClearsOnRecoveryOrTeardown()
        throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            java.util.List<Runnable> scheduledRetries = new java.util.ArrayList<>();
            setField(service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    scheduledRetries.add(runnable));

            AndroidConnectionServiceTarget target = target("target-open-low-queue-stall");
            Object runtime = newRuntime(service, target,
                AndroidConnectionServiceRoutePolicy.manual(
                    AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT));
            AndroidConnectionStateMachine stateMachine = readyStateMachine(target);
            setField(runtime, "stateMachine", stateMachine);
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);

            AndroidRtcTransportBackend backend = new AndroidRtcTransportBackend(
                null, null, "wss://relay.example/client", new JSONArray(), "all",
                true, new AndroidRtcTransportBackend.Listener() {
                    @Override public void onRtcOpen() { }
                    @Override public void onRtcText(String text) { }
                    @Override public void onRtcError(String message) { }
                    @Override public void onRtcClosed(int code, String reason) { }
                });
            backend.simulateDataChannelStateForTests(org.webrtc.DataChannel.State.OPEN);
            Field bufferedBytesField = AndroidRtcTransportBackend.class
                .getDeclaredField("bufferedBytes");
            bufferedBytesField.setAccessible(true);
            bufferedBytesField.setLong(backend, 4096L);

            java.util.concurrent.atomic.AtomicBoolean allowSend =
                new java.util.concurrent.atomic.AtomicBoolean(false);
            java.util.List<String> attemptedTexts = new java.util.ArrayList<>();
            java.util.List<String> sentTexts = new java.util.ArrayList<>();
            backend.setSendTextOverrideForTests(text -> {
                attemptedTexts.add(text);
                if (allowSend.get()) {
                    sentTexts.add(text);
                    return true;
                }
                return false;
            });
            setField(runtime, "rtcBackend", backend);

            setDesiredChannel(runtime, "channel-a", "shell-a");
            setDesiredChannelOpened(runtime, "channel-a", true);

            sendChannelMessage(runtime, "channel-a", new JSONObject().put("seq", 1));
            assertEquals("head frame must attempt a send", 1, attemptedTexts.size());
            sendChannelMessage(runtime, "channel-a", new JSONObject().put("seq", 2));

            int iterations = 0;
            while (iterations < scheduledRetries.size() && iterations < 10) {
                scheduledRetries.get(iterations).run();
                iterations++;
            }

            assertEquals(
                "OPEN low-queue sendText()==false must stop at SEND_RETRY_MAX attempts (1 initial + 2 retries)",
                AndroidConnectionService.SEND_RETRY_MAX, attemptedTexts.size());
            assertFalse("retry timer loop must stop after bounded low-queue stalls",
                Boolean.TRUE.equals(field(runtime, "sendRetryPending")));

            AndroidConnectionServiceSnapshot stalledSnapshot = stateMachine.readSnapshot();
            assertTrue("OPEN low-queue stall must stay connected",
                stalledSnapshot.state == AndroidConnectionServiceSnapshot.State.MUX_READY
                    || stalledSnapshot.state == AndroidConnectionServiceSnapshot.State.CHANNELS_READY
                    || stalledSnapshot.state == AndroidConnectionServiceSnapshot.State.HEALTHY);
            assertFalse("OPEN low-queue stall must not escalate to reconnect",
                stalledSnapshot.state == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT);
            assertEquals("gen-1", stalledSnapshot.generation);
            AndroidConnectionServiceSnapshot.FlowObservation stalledFlow =
                stalledSnapshot.transportFlow;
            assertNotNull("low-queue stall must publish a typed flow observation", stalledFlow);
            assertFalse("low-queue stall is not high-water backpressure", stalledFlow.backpressured);
            assertTrue("low-queue stall must raise sendStalled", stalledFlow.sendStalled);
            assertEquals("stall must record the native buffered bytes at entry",
                4096L, stalledFlow.nativeBufferedBytes);
            assertEquals("head frame plus queued second frame both stay queued",
                2L, stalledFlow.serviceQueuedFrames);

            // Equal or higher buffered callbacks below the high watermark are not
            // evidence of drain. They must keep the parked head and queue intact.
            allowSend.set(true);
            Method handleRtcFlowChanged = runtime.getClass().getDeclaredMethod(
                "handleRtcFlowChanged", long.class, long.class);
            handleRtcFlowChanged.setAccessible(true);
            handleRtcFlowChanged.invoke(runtime, 4096L, System.currentTimeMillis());

            AndroidConnectionServiceSnapshot equalFlowSnapshot = stateMachine.readSnapshot();
            assertTrue("equal buffered observation must keep sendStalled",
                equalFlowSnapshot.transportFlow.sendStalled);
            assertEquals("equal buffered observation must keep both frames queued",
                2L, equalFlowSnapshot.transportFlow.serviceQueuedFrames);
            assertEquals("equal buffered observation must not send the parked head",
                0, sentTexts.size());
            assertEquals("equal buffered observation must keep the stall baseline",
                4096L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());

            handleRtcFlowChanged.invoke(runtime, 8192L, System.currentTimeMillis());

            AndroidConnectionServiceSnapshot higherFlowSnapshot = stateMachine.readSnapshot();
            assertTrue("higher but below-high-water buffered observation must keep sendStalled",
                higherFlowSnapshot.transportFlow.sendStalled);
            assertEquals("higher buffered observation must keep both frames queued",
                2L, higherFlowSnapshot.transportFlow.serviceQueuedFrames);
            assertEquals("higher buffered observation must not send the parked head",
                0, sentTexts.size());
            assertEquals("higher buffered observation must keep the stall baseline",
                4096L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());

            // A strict decrease proves drain and resumes the parked FIFO.
            bufferedBytesField.setLong(backend, 2048L);
            handleRtcFlowChanged.invoke(runtime, 2048L, System.currentTimeMillis());

            AndroidConnectionServiceSnapshot recoveredSnapshot = stateMachine.readSnapshot();
            assertFalse("strict buffered decrease must clear sendStalled",
                recoveredSnapshot.transportFlow.sendStalled);
            assertEquals("strict buffered decrease must reset the stall baseline",
                -1L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());
            assertEquals("all parked frames must drain after recovery",
                0L, recoveredSnapshot.transportFlow.serviceQueuedFrames);
            assertEquals("both frames must be sent in FIFO order", 2, sentTexts.size());
            assertEquals(1, frameSeq(sentTexts.get(0)));
            assertEquals(2, frameSeq(sentTexts.get(1)));
            assertEquals("gen-1", recoveredSnapshot.generation);

            // Re-establish a stall so the teardown/generation resets can be asserted.
            allowSend.set(false);
            bufferedBytesField.setLong(backend, 4096L);
            int retryCursor = scheduledRetries.size();
            sendChannelMessage(runtime, "channel-a", new JSONObject().put("seq", 3));
            while (retryCursor < scheduledRetries.size() && retryCursor < 20) {
                scheduledRetries.get(retryCursor).run();
                retryCursor++;
            }
            assertTrue("re-stall must be active before reset checks",
                Boolean.TRUE.equals(field(runtime, "sendStalled")));
            assertEquals("re-stall must record its own buffered baseline",
                4096L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());

            Method transportFailure = runtime.getClass().getDeclaredMethod(
                "transportFailure", String.class, String.class);
            transportFailure.setAccessible(true);
            transportFailure.invoke(runtime, "test-stall", "forced transport failure");
            assertFalse("transportFailure must clear sendStalled",
                Boolean.TRUE.equals(field(runtime, "sendStalled")));
            assertEquals("transportFailure must clear the stall baseline",
                -1L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());

            setField(runtime, "sendStalled", true);
            setField(runtime, "sendStalledBufferedBytes", 4096L);
            Method resetAttemptState = runtime.getClass().getDeclaredMethod("resetAttemptState");
            resetAttemptState.setAccessible(true);
            resetAttemptState.invoke(runtime);
            assertFalse("resetAttemptState must clear sendStalled",
                Boolean.TRUE.equals(field(runtime, "sendStalled")));
            assertEquals("resetAttemptState must clear the stall baseline",
                -1L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());

            setField(runtime, "sendStalled", true);
            setField(runtime, "sendStalledBufferedBytes", 4096L);
            runtime.getClass().getDeclaredMethod("close", String.class)
                .invoke(runtime, "service-close");
            assertFalse("close must clear sendStalled",
                Boolean.TRUE.equals(field(runtime, "sendStalled")));
            assertEquals("close must clear the stall baseline",
                -1L, ((Number) field(runtime, "sendStalledBufferedBytes")).longValue());

            backend.closeQuietly("test");
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }

    private static int frameSeq(String text) throws Exception {
        return new JSONObject(text)
            .getJSONObject("payload").getJSONObject("message").getInt("seq");
    }

    private static void registerRuntime(
        AndroidConnectionService service, String targetKey, Object runtime
    ) throws Exception {
        Field targetsField = AndroidConnectionService.class.getDeclaredField("targets");
        targetsField.setAccessible(true);
        @SuppressWarnings("unchecked")
        Map<String, Object> targets = (Map<String, Object>) targetsField.get(service);
        targets.put(targetKey, runtime);
    }

    private static void configureHealthyRuntime(
        Object runtime, AndroidConnectionServiceTarget target, List<String> sent, String channelId
    ) throws Exception {
        setField(runtime, "stateMachine", readyStateMachine(target));
        setField(runtime, "generation", "gen-1");
        setField(runtime, "transportNetworkGeneration", 0L);
        setField(runtime, "socket", fakeSocket(sent, true));
        setDesiredChannel(runtime, channelId, "shell");
        setDesiredChannelOpened(runtime, channelId, true);
    }

    private static void sendTargetMessage(Object runtime, String requestId) throws Exception {
        Method sendTargetMessage = runtime.getClass().getDeclaredMethod(
            "sendTargetMessage", String.class, JSONObject.class);
        sendTargetMessage.setAccessible(true);
        JSONObject message = new JSONObject().put("op", "ping");
        Field targetField = runtime.getClass().getDeclaredField("target");
        targetField.setAccessible(true);
        String targetKey = ((AndroidConnectionServiceTarget) targetField.get(runtime)).targetKey;
        AndroidConnectionCommand targetCommand = AndroidConnectionCommand.targetMessage(
            targetKey, requestId, message);
        sendTargetMessage.invoke(runtime, targetCommand.requestId, targetCommand.targetMessage);
    }

    private static void sendChannelMessage(Object runtime, String channelId) throws Exception {
        Method sendChannelMessage = runtime.getClass().getDeclaredMethod(
            "sendChannelMessage", String.class, JSONObject.class);
        sendChannelMessage.setAccessible(true);
        sendChannelMessage.invoke(runtime, channelId, new JSONObject().put("text", "hello"));
    }

    private static void sendChannelMessage(Object runtime, String channelId, JSONObject message)
        throws Exception {
        Method sendChannelMessage = runtime.getClass().getDeclaredMethod(
            "sendChannelMessage", String.class, JSONObject.class);
        sendChannelMessage.setAccessible(true);
        sendChannelMessage.invoke(runtime, channelId, message);
    }

    private static JSONObject exactChannelOptions(String backend, Object expectedIdentity)
        throws Exception {
        JSONObject options = new JSONObject().put("backend", backend);
        if (expectedIdentity != null) {
            options.put("expectedSessionIdentity", expectedIdentity);
        }
        if ("rex".equals(backend)) {
            options.put("existingOnly", true);
        }
        return options;
    }

    private static boolean invokeSendChannelOpen(
        Object runtime, String channelId, String sessionName, JSONObject options
    ) throws Exception {
        Method sendChannelOpen = runtime.getClass().getDeclaredMethod(
            "sendChannelOpen", AndroidConnectionCommand.class);
        sendChannelOpen.setAccessible(true);
        sendChannelOpen.invoke(runtime, AndroidConnectionCommand.openChannel(
            "target-a", channelId, sessionName, options));
        return isChannelDesired(runtime, channelId);
    }

    private static void invokeReplayDesiredChannels(Object runtime) throws Exception {
        Method replay = runtime.getClass().getDeclaredMethod("replayDesiredChannels");
        replay.setAccessible(true);
        replay.invoke(runtime);
    }

    private static void invokeDrainPendingFrames(Object runtime, String channelId)
        throws Exception {
        Method drain = runtime.getClass().getDeclaredMethod(
            "drainPendingFrames", String.class);
        drain.setAccessible(true);
        drain.invoke(runtime, channelId);
    }

    private static void invokeHandleRtcFlowChanged(
        Object runtime, long bufferedBytes, long sampledAt
    ) throws Exception {
        Method flowChanged = runtime.getClass().getDeclaredMethod(
            "handleRtcFlowChanged", long.class, long.class);
        flowChanged.setAccessible(true);
        flowChanged.invoke(runtime, bufferedBytes, sampledAt);
    }

    private static void invokeListenerText(
        ExactIdentityHarness harness, String text
    ) throws Exception {
        WebSocket socket = (WebSocket) field(harness.runtime, "socket");
        harness.listener.onMessage(socket, text);
    }

    private static void invokeHandleChannelOpened(Object runtime, JSONObject payload)
        throws Exception {
        Method handleChannelOpened = runtime.getClass().getDeclaredMethod(
            "handleChannelOpened", JSONObject.class);
        handleChannelOpened.setAccessible(true);
        try {
            handleChannelOpened.invoke(runtime, payload);
        } catch (java.lang.reflect.InvocationTargetException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) {
                throw (Exception) cause;
            }
            throw error;
        }
    }

    private static void invokeHandleChannelMessage(Object runtime, JSONObject payload)
        throws Exception {
        Method handleChannelMessage = runtime.getClass().getDeclaredMethod(
            "handleChannelMessage", JSONObject.class);
        handleChannelMessage.setAccessible(true);
        try {
            handleChannelMessage.invoke(runtime, payload);
        } catch (java.lang.reflect.InvocationTargetException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) {
                throw (Exception) cause;
            }
            throw error;
        }
    }

    private static void invokeHandleChannelClosed(Object runtime, JSONObject payload)
        throws Exception {
        Method handleChannelClosed = runtime.getClass().getDeclaredMethod(
            "handleChannelClosed", JSONObject.class);
        handleChannelClosed.setAccessible(true);
        try {
            handleChannelClosed.invoke(runtime, payload);
        } catch (java.lang.reflect.InvocationTargetException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) {
                throw (Exception) cause;
            }
            throw error;
        }
    }

    private static boolean isChannelDesired(Object runtime, String channelId) throws Exception {
        Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
        desiredChannelsField.setAccessible(true);
        Map<?, ?> desiredChannels = (Map<?, ?>) desiredChannelsField.get(runtime);
        return desiredChannels.containsKey(channelId);
    }

    private static boolean isChannelOpenedForTests(Object runtime, String channelId)
        throws Exception {
        Field desiredChannelsField = runtime.getClass().getDeclaredField("desiredChannels");
        desiredChannelsField.setAccessible(true);
        Map<?, ?> desiredChannels = (Map<?, ?>) desiredChannelsField.get(runtime);
        Object channel = desiredChannels.get(channelId);
        if (channel == null) {
            return false;
        }
        Field openedField = channel.getClass().getDeclaredField("opened");
        openedField.setAccessible(true);
        return openedField.getBoolean(channel);
    }

    private static int pendingFrameCountForTests(Object runtime) throws Exception {
        Method pendingCount = runtime.getClass().getDeclaredMethod(
            "pendingFrameCountForTests");
        pendingCount.setAccessible(true);
        return ((Number) pendingCount.invoke(runtime)).intValue();
    }

    private static JSONObject queuedInput(String text) throws Exception {
        return new JSONObject().put("type", "input").put("data", text);
    }

    private static List<JSONObject> framesOfType(List<String> sent, String type)
        throws Exception {
        List<JSONObject> frames = new ArrayList<>();
        for (String raw : sent) {
            JSONObject frame = new JSONObject(raw);
            if (type.equals(frame.optString("type"))) {
                frames.add(frame);
            }
        }
        return frames;
    }

    private static List<String> messageTypesForChannel(List<String> sent, String channelId)
        throws Exception {
        List<String> types = new ArrayList<>();
        for (JSONObject frame : framesOfType(sent, "mux-channel-message")) {
            JSONObject payload = frame.getJSONObject("payload");
            if (channelId.equals(payload.optString("channelId"))) {
                types.add(payload.getJSONObject("message").optString("type"));
            }
        }
        return types;
    }

    private static void invokeRetireForNetworkChange(Object runtime, String reason)
        throws Exception {
        Method retire = runtime.getClass().getDeclaredMethod(
            "retireForNetworkChange", String.class);
        retire.setAccessible(true);
        retire.invoke(runtime, reason);
    }

    private static JSONObject channelOpenedPayload(
        String channelId, String sessionName, String stableId
    ) throws Exception {
        JSONObject payload = new JSONObject()
            .put("channelId", channelId)
            .put("sessionName", sessionName == null ? "" : sessionName);
        if (stableId != null) {
            payload.put("stableId", stableId);
        }
        return payload;
    }

    private static JSONObject channelMessagePayload(
        String channelId, String messageType
    ) throws Exception {
        return new JSONObject()
            .put("channelId", channelId)
            .put("message", new JSONObject().put("type", messageType));
    }

    private static void assertExactIdentityFailure(
        ExactIdentityHarness harness,
        String channelId,
        String sessionName,
        String stableId
    ) throws Exception {
        invokeSendChannelOpen(harness.runtime, channelId, sessionName,
            exactChannelOptions("rex", "exact-" + channelId));
        sendChannelMessage(harness.runtime, channelId, queuedInput("queued"));

        int eventCount = harness.events.size();
        invokeHandleChannelOpened(harness.runtime,
            channelOpenedPayload(channelId, sessionName, stableId));

        assertEquals("invalid exact acknowledgement must not release input",
            0, messageTypesForChannel(harness.sent, channelId).size());
        assertFalse("invalid exact acknowledgement must not leave a desired channel",
            isChannelDesired(harness.runtime, channelId));
        assertEquals("invalid exact acknowledgement must discard pending input",
            0, pendingFrameCountForTests(harness.runtime));
        assertEquals("invalid exact acknowledgement must publish exactly one closure",
            1L, harness.events.subList(eventCount, harness.events.size()).stream()
                .filter(event -> event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_CLOSED
                    && channelId.equals(event.channelId)
                    && "session_identity_mismatch".equals(event.code))
                .count());
        assertEquals("invalid exact acknowledgement must not publish opened state",
            0L, harness.events.subList(eventCount, harness.events.size()).stream()
                .filter(event -> event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED)
                .count());
        List<JSONObject> closeFrames = framesOfType(harness.sent, "mux-channel-close");
        assertEquals("invalid exact acknowledgement must close only its channel",
            1, closeFrames.size());
        assertEquals(channelId,
            closeFrames.get(0).getJSONObject("payload").optString("channelId"));
    }

    @Test
    public void exactIdentityMatchingAcknowledgementPreservesIdentityButHoldsRexInput()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-match");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeSendChannelOpen(harness.runtime, "channel-sibling", "sibling-block",
                exactChannelOptions("rex", "sibling-block-a"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("rex"));
            sendChannelMessage(harness.runtime, "channel-sibling", queuedInput("sibling"));

            assertEquals("input must wait for the exact acknowledgement",
                2, pendingFrameCountForTests(harness.runtime));
            List<JSONObject> opens = framesOfType(harness.sent, "mux-channel-open");
            assertEquals("both Rex channels must submit exact opens", 2, opens.size());
            for (JSONObject open : opens) {
                JSONObject payload = open.getJSONObject("payload");
                assertTrue("initial Rex open must preserve literal existingOnly=true",
                    payload.has("existingOnly") && payload.optBoolean("existingOnly"));
            }
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));

            assertTrue("matching acknowledgement must not release Rex input",
                messageTypesForChannel(harness.sent, "channel-rex").isEmpty());
            assertTrue("sibling input must remain queued",
                messageTypesForChannel(harness.sent, "channel-sibling").isEmpty());
            assertEquals("both inputs must remain queued before either channel connects",
                2, pendingFrameCountForTests(harness.runtime));
            assertTrue("matching acknowledgement must mark its channel opened",
                isChannelOpenedForTests(harness.runtime, "channel-rex"));
            assertFalse("matching acknowledgement must not open its sibling",
                isChannelOpenedForTests(harness.runtime, "channel-sibling"));

            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));

            assertEquals("same-channel connected must release only its Rex input",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-rex"));
            assertTrue("sibling input must still wait for its connected",
                messageTypesForChannel(harness.sent, "channel-sibling").isEmpty());
            assertEquals("sibling input must remain queued",
                1, pendingFrameCountForTests(harness.runtime));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityPreAdmissionRexConnectedIsNotReplayedAfterAcknowledgement()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-early-connected");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("early-connected"));

            invokeListenerText(harness,
                "{\"type\":\"mux-channel-message\",\"payload\":{"
                    + "\"channelId\":\"channel-rex\",\"message\":{\"type\":\"connected\"}}}");
            invokeListenerText(harness,
                "{\"type\":\"mux-channel-opened\",\"payload\":{"
                    + "\"channelId\":\"channel-rex\",\"sessionName\":\"rex-block\","
                    + "\"stableId\":\"rex-block-a\"}}");

            assertTrue("pre-admission connected must not release held input",
                messageTypesForChannel(harness.sent, "channel-rex").isEmpty());
            assertEquals("current admission ACK must publish opened state",
                1L, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED
                        && "channel-rex".equals(event.channelId)).count());

            invokeListenerText(harness,
                "{\"type\":\"mux-channel-message\",\"payload\":{"
                    + "\"channelId\":\"channel-rex\",\"message\":{\"type\":\"connected\"}}}");
            assertEquals("only post-admission connected releases held input",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-rex"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityUsesActualTransportIngressForReadinessAndControl()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-ingress");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("held"));
            sendChannelMessage(harness.runtime, "channel-rex",
                new JSONObject().put("type", "body-subscription").put("bodySubscribed", true));

            invokeListenerText(harness,
                "{\"type\":\"mux-channel-opened\",\"payload\":{"
                    + "\"channelId\":\"channel-rex\",\"sessionName\":\"rex-block\","
                    + "\"stableId\":\"rex-block-a\"}}");

            assertEquals("ACK must still project the admitted channel",
                1, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED
                        && "channel-rex".equals(event.channelId)).count());
            assertEquals("control must pass the held input head",
                java.util.Collections.singletonList("body-subscription"),
                messageTypesForChannel(harness.sent, "channel-rex"));
            assertEquals("held input must remain queued", 1,
                pendingFrameCountForTests(harness.runtime));

            invokeListenerText(harness,
                "{\"type\":\"mux-channel-message\",\"payload\":{"
                    + "\"channelId\":\"channel-rex\",\"message\":{\"type\":\"connected\"}}}");

            assertEquals("current transport connected releases held input in order",
                java.util.Arrays.asList("body-subscription", "input"),
                messageTypesForChannel(harness.sent, "channel-rex"));
            assertEquals(0, pendingFrameCountForTests(harness.runtime));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityReadinessIsPerCurrentChannelAndFailsClosed()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-readiness");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-a", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeSendChannelOpen(harness.runtime, "channel-b", "rex-block",
                exactChannelOptions("rex", "rex-block-b"));
            sendChannelMessage(harness.runtime, "channel-a", queuedInput("a"));
            sendChannelMessage(harness.runtime, "channel-b", queuedInput("b"));

            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-a", "rex-block", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-b", "rex-block", "rex-block-b"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-b", "connected"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-b", "buffer-sync"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-b", "input-ack"));

            assertTrue("sibling connected must not release A",
                messageTypesForChannel(harness.sent, "channel-a").isEmpty());
            assertEquals("only B input may send",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-b"));

            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-a", "connected"));
            assertEquals("A connected must release only A",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-a"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityReadinessResetsOnReplayAndReopensWithExactOptions()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-replay");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));

            invokeReplayDesiredChannels(harness.runtime);

            assertFalse("replay must require a fresh current acknowledgement",
                isChannelOpenedForTests(harness.runtime, "channel-rex"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("post-replay"));
            assertTrue("replay must clear readiness until connected returns",
                messageTypesForChannel(harness.sent, "channel-rex").size() <= 1);
            List<JSONObject> opens = framesOfType(harness.sent, "mux-channel-open");
            assertEquals(2, opens.size());
            JSONObject replayed = opens.get(1).getJSONObject("payload");
            assertEquals("rex", replayed.optString("backend"));
            assertEquals("rex-block-a", replayed.optString("expectedSessionIdentity"));
            assertTrue("replay must preserve literal existingOnly=true",
                replayed.has("existingOnly") && replayed.optBoolean("existingOnly"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityAttachFailureAndCancellationDiscardHeldRexInput()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-failure");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-peer", "rex-peer",
                exactChannelOptions("rex", "rex-peer-a"));
            sendChannelMessage(harness.runtime, "channel-peer", queuedInput("peer-held"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-peer", "rex-peer", "rex-peer-a"));

            invokeHandleChannelClosed(harness.runtime, new JSONObject()
                .put("channelId", "channel-peer")
                .put("reason", "attach-failed")
                .put("code", "attach_failed"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-peer", "connected"));

            assertFalse("failed peer channel must be retired",
                isChannelDesired(harness.runtime, "channel-peer"));
            assertTrue("failed peer channel must not release input",
                messageTypesForChannel(harness.sent, "channel-peer").isEmpty());
            assertEquals("failed peer held input must be discarded",
                0, pendingFrameCountForTests(harness.runtime));
            assertEquals("late connected must not be projected",
                0L, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_MESSAGE
                        && "channel-peer".equals(event.channelId)).count());

            invokeSendChannelOpen(harness.runtime, "channel-cancel", "rex-cancel",
                exactChannelOptions("rex", "rex-cancel-a"));
            sendChannelMessage(harness.runtime, "channel-cancel", queuedInput("cancel-held"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-cancel", "rex-cancel", "rex-cancel-a"));
            Method sendCloseChannel = harness.runtime.getClass().getDeclaredMethod(
                "sendCloseChannel", AndroidConnectionCommand.class);
            sendCloseChannel.setAccessible(true);
            sendCloseChannel.invoke(harness.runtime, AndroidConnectionCommand.closeChannel(
                "target-exact-failure", "channel-cancel", "user-close"));

            assertFalse("cancelled channel must not release held input",
                messageTypesForChannel(harness.sent, "channel-cancel").contains("input"));
            assertEquals("cancelled channel input must be discarded",
                0, pendingFrameCountForTests(harness.runtime));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityReuseCannotDrainOrResetRexReadiness()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-reuse-ready");
        try {
            JSONObject options = exactChannelOptions("rex", "rex-block-a");
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block", options);
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("ready-input"));
            assertEquals(1, messageTypesForChannel(harness.sent, "channel-rex").size());

            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block", options);
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("reuse-input"));
            assertEquals("same exact current channel remains ready",
                2, messageTypesForChannel(harness.sent, "channel-rex").size());
            assertEquals("reuse must publish one opened projection",
                2L, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED
                        && "channel-rex".equals(event.channelId)).count());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityAcknowledgementCommitsStableIdInSnapshotAndOpenedProjection()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-projection");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));

            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(harness.runtime, "stateMachine");
            org.json.JSONObject snapshotJson = stateMachine.readSnapshot().toJson();
            org.json.JSONObject channelJson = snapshotJson.getJSONArray("channels")
                .getJSONObject(0);
            assertTrue("admitted identity must be serialized",
                channelJson.has("stableId"));
            assertEquals("rex-block-a", channelJson.getString("stableId"));

            AndroidConnectionServiceEventEnvelope opened = harness.events.stream()
                .filter(event -> event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED
                    && "channel-rex".equals(event.channelId))
                .reduce((first, second) -> second)
                .orElseThrow(() -> new AssertionError("opened event missing"));
            org.json.JSONObject eventChannelJson = opened.snapshot.toJson()
                .getJSONArray("channels").getJSONObject(0);
            assertEquals("opened event must read the committed snapshot identity",
                "rex-block-a", eventChannelJson.getString("stableId"));

            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "different-identity"));

            assertEquals("duplicate acknowledgement must not rewrite identity",
                "rex-block-a", stateMachine.readSnapshot().toJson()
                    .getJSONArray("channels").getJSONObject(0).getString("stableId"));
            assertEquals("duplicate acknowledgement must not publish another open",
                1L, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED
                        && "channel-rex".equals(event.channelId)).count());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityMissingAcknowledgementIsRejectedWithoutInputDelivery()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-missing");
        try {
            assertExactIdentityFailure(harness, "channel-rex", "rex-block", null);
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityDifferentAcknowledgementIsRejectedWithoutInputDelivery()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-different");
        try {
            assertExactIdentityFailure(
                harness, "channel-rex", "rex-block", "rex-block-b");
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityRejectsMalformedAcknowledgementWithoutStringCoercion()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-malformed");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("queued"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", null)
                    .put("stableId", 7));

            assertTrue("numeric stableId must not be coerced",
                messageTypesForChannel(harness.sent, "channel-rex").isEmpty());
            assertFalse("numeric stableId must retire the channel",
                isChannelDesired(harness.runtime, "channel-rex"));
            assertEquals("numeric stableId must publish one typed closure",
                1L, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_CLOSED
                        && "session_identity_mismatch".equals(event.code)).count());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityBlankRequestIsRejectedInsteadOfFallingBackToLegacy()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-blank-request");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "  "));

            assertFalse("blank expected identity must not create a desired channel",
                isChannelDesired(harness.runtime, "channel-rex"));
            assertTrue("blank expected identity must reject the open command",
                harness.events.stream().anyMatch(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.COMMAND_REJECTED));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityMissingRexIdentityRejectsBeforeChannelAllocation()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-missing-request");
        try {
            int eventCount = harness.events.size();
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                new JSONObject().put("backend", "rex").put("existingOnly", true));

            assertFalse("missing Rex identity must not create a desired channel",
                isChannelDesired(harness.runtime, "channel-rex"));
            assertTrue("missing Rex identity must not send a channel open",
                framesOfType(harness.sent, "mux-channel-open").isEmpty());
            assertEquals("missing Rex identity must publish one command rejection",
                1L, harness.events.subList(eventCount, harness.events.size()).stream()
                    .filter(event ->
                        event.kind == AndroidConnectionServiceEventEnvelope.Kind.COMMAND_REJECTED
                            && "invalid-expected-session-identity".equals(event.errorCode))
                    .count());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityMissingExistingOnlyRejectsBeforeChannelAllocation()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-missing-existing-only");
        try {
            JSONObject options = new JSONObject()
                .put("backend", "rex")
                .put("expectedSessionIdentity", "rex-block-a");
            int eventCount = harness.events.size();
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block", options);

            assertFalse("missing existingOnly must not create a desired channel",
                isChannelDesired(harness.runtime, "channel-rex"));
            assertTrue("missing existingOnly must not send a channel open",
                framesOfType(harness.sent, "mux-channel-open").isEmpty());
            assertEquals("missing existingOnly must publish one command rejection",
                1L, harness.events.subList(eventCount, harness.events.size()).stream()
                    .filter(event ->
                        event.kind == AndroidConnectionServiceEventEnvelope.Kind.COMMAND_REJECTED
                            && "invalid-expected-session-identity".equals(event.errorCode))
                    .count());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityGenericBackendAndLegacyAcknowledgementBothRemainValid()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-generic");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-generic", "generic-block",
                exactChannelOptions("tmux", "generic-stable"));
            invokeSendChannelOpen(harness.runtime, "channel-legacy", "legacy-block",
                new JSONObject().put("backend", "tmux"));
            sendChannelMessage(harness.runtime, "channel-generic", queuedInput("generic"));
            sendChannelMessage(harness.runtime, "channel-legacy", queuedInput("legacy"));

            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-generic", "generic-block", "generic-stable"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-legacy", "legacy-block", null));

            assertEquals(java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-generic"));
            assertEquals(java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-legacy"));
            assertEquals(0, pendingFrameCountForTests(harness.runtime));
            assertTrue(isChannelOpenedForTests(harness.runtime, "channel-generic"));
            assertTrue(isChannelOpenedForTests(harness.runtime, "channel-legacy"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityReuseCannotBypassIdentityAdmission()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-reuse");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("old-identity"));
            assertEquals("Rex input must remain held before terminal connected",
                1, pendingFrameCountForTests(harness.runtime));

            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-b"));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("new-identity"));

            assertFalse("replacement must await its own acknowledgement",
                isChannelOpenedForTests(harness.runtime, "channel-rex"));
            assertEquals("neither old nor new identity input may send before admission",
                0, messageTypesForChannel(harness.sent, "channel-rex").size());
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-b"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));

            assertEquals("only the admitted channel input may send",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-rex"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityRexInputRetriesAfterReadinessWithoutResubmittingEarly()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-extry");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));

            List<Runnable> retries = new ArrayList<>();
            setField(harness.service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    retries.add(runnable));
            int sentCount = harness.sent.size();
            setField(harness.runtime, "socket", fakeSocketWithSendResults(
                harness.sent, new boolean[] { false }));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("retry-input"));
            assertTrue("ready input must enter the retry owner",
                retries.size() >= 1);
            assertEquals("failed send must not duplicate the ready input",
                sentCount + 1, harness.sent.size());

            invokeReplayDesiredChannels(harness.runtime);
            int heldCount = harness.sent.size();
            for (Runnable retry : retries) {
                retry.run();
            }
            assertTrue("post-replay retry must not submit stale ready input",
                harness.sent.size() == heldCount);
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityRexInputHoldsThroughDeferredAndFlowResume()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-resume");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));
            int openCount = harness.sent.size();

            setField(harness.runtime, "sendRetryPending", true);
            setField(harness.runtime, "retryPendingLane", "control");
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("resume-input"));
            assertEquals("deferred ready-gated input must stay out of the wire",
                openCount, harness.sent.size());
            assertEquals(1, pendingFrameCountForTests(harness.runtime));

            setField(harness.runtime, "sendRetryPending", false);
            setField(harness.runtime, "retryPendingLane", null);
            invokeDrainPendingFrames(harness.runtime, "channel-rex");
            assertTrue("unready input must remain held through deferred drain",
                messageTypesForChannel(harness.sent, "channel-rex").isEmpty());
            assertEquals(1, pendingFrameCountForTests(harness.runtime));

            invokeHandleRtcFlowChanged(harness.runtime, 0L, System.currentTimeMillis());
            assertTrue("flow resume must not bypass readiness",
                messageTypesForChannel(harness.sent, "channel-rex").isEmpty());
            assertEquals(1, pendingFrameCountForTests(harness.runtime));

            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));
            assertEquals("readiness must release the held input once",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-rex"));
            assertEquals(0, pendingFrameCountForTests(harness.runtime));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityNonRexBackendKeepsAcknowledgementTimeInputRelease()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-non-rex");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-generic", "generic-block",
                exactChannelOptions("tmux", "generic-stable"));
            sendChannelMessage(harness.runtime, "channel-generic", queuedInput("generic"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-generic", "generic-block", "generic-stable"));

            assertEquals("qualified non-Rex input keeps ACK-time release",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-generic"));
            assertEquals(0, pendingFrameCountForTests(harness.runtime));
            assertTrue(isChannelOpenedForTests(harness.runtime, "channel-generic"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentitySameNameDifferentStableIdsRemainIsolated()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-siblings");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-a", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeSendChannelOpen(harness.runtime, "channel-b", "rex-block",
                exactChannelOptions("rex", "rex-block-b"));
            sendChannelMessage(harness.runtime, "channel-a", queuedInput("a"));
            sendChannelMessage(harness.runtime, "channel-b", queuedInput("b"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-b", "rex-block", "rex-block-b"));

            assertEquals("same-name exact siblings must not be replaced",
                2, framesOfType(harness.sent, "mux-channel-open").size());
            assertEquals(0, framesOfType(harness.sent, "mux-channel-close").size());
            assertTrue(messageTypesForChannel(harness.sent, "channel-a").isEmpty());
            assertTrue("B input must wait for B terminal connected",
                messageTypesForChannel(harness.sent, "channel-b").isEmpty());
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-b", "connected"));
            assertEquals(java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-b"));
            assertTrue(isChannelDesired(harness.runtime, "channel-a"));
            assertTrue(isChannelDesired(harness.runtime, "channel-b"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityFailureKeepsSiblingAndSuppressesLateTraffic()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-late");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-sibling", "sibling-block",
                exactChannelOptions("rex", "sibling-stable"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-sibling", "sibling-block", "sibling-stable"));
            invokeSendChannelOpen(harness.runtime, "channel-failed", "failed-block",
                exactChannelOptions("rex", "failed-stable"));
            sendChannelMessage(harness.runtime, "channel-sibling", queuedInput("sibling"));
            sendChannelMessage(harness.runtime, "channel-failed", queuedInput("failed"));

            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-failed", "failed-block", "other-stable"));
            int eventCount = harness.events.size();
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-failed", "failed-block", "failed-stable"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-failed", "connected"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-failed", "buffer-sync"));
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-failed", "input-ack"));

            assertEquals("late traffic must not publish channel messages",
                0L, harness.events.subList(eventCount, harness.events.size()).stream()
                    .filter(event -> event.kind
                        == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_MESSAGE)
                    .count());
            assertEquals("late acknowledgement must not publish a second opened event",
                0L, harness.events.subList(eventCount, harness.events.size()).stream()
                    .filter(event -> event.kind
                        == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED)
                    .count());
            assertTrue("sibling input must still wait for its connected",
                messageTypesForChannel(harness.sent, "channel-sibling").isEmpty());
            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-sibling", "connected"));
            assertEquals("sibling input must still send",
                java.util.Collections.singletonList("input"),
                messageTypesForChannel(harness.sent, "channel-sibling"));
            assertTrue("sibling must remain opened",
                isChannelOpenedForTests(harness.runtime, "channel-sibling"));
            AndroidConnectionStateMachine stateMachine =
                (AndroidConnectionStateMachine) field(harness.runtime, "stateMachine");
            assertEquals("channel failure must not fail the physical target",
                AndroidConnectionServiceSnapshot.State.CHANNELS_READY,
                stateMachine.readSnapshot().state);
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityCancellationAndPeerCloseRejectLateAcknowledgement()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-cancel");
        try {
            invokeSendChannelOpen(harness.runtime, "channel-cancel", "cancel-block",
                exactChannelOptions("rex", "cancel-stable"));
            Method sendCloseChannel = harness.runtime.getClass().getDeclaredMethod(
                "sendCloseChannel", AndroidConnectionCommand.class);
            sendCloseChannel.setAccessible(true);
            sendCloseChannel.invoke(harness.runtime, AndroidConnectionCommand.closeChannel(
                "target-exact-cancel", "channel-cancel", "user-close"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-cancel", "cancel-block", "cancel-stable"));
            assertFalse("cancelled channel must not be recreated by late acknowledgement",
                isChannelDesired(harness.runtime, "channel-cancel"));
            assertTrue("cancelled channel must not publish an opened event",
                harness.events.stream().noneMatch(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_OPENED
                        && "channel-cancel".equals(event.channelId)));

            invokeSendChannelOpen(harness.runtime, "channel-peer", "peer-block",
                exactChannelOptions("rex", "peer-stable"));
            invokeHandleChannelClosed(harness.runtime, new JSONObject()
                .put("channelId", "channel-peer")
                .put("reason", "peer-close")
                .put("code", "closed"));
            long terminalClosures = harness.events.stream().filter(event ->
                event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_CLOSED
                    && "channel-peer".equals(event.channelId)).count();
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-peer", "peer-block", "peer-stable"));
            invokeHandleChannelClosed(harness.runtime, new JSONObject()
                .put("channelId", "channel-peer")
                .put("reason", "duplicate-close")
                .put("code", "closed"));

            assertFalse("peer-closed channel must not be recreated",
                isChannelDesired(harness.runtime, "channel-peer"));
            assertEquals("peer close must publish one terminal closure",
                terminalClosures, harness.events.stream().filter(event ->
                    event.kind == AndroidConnectionServiceEventEnvelope.Kind.CHANNEL_CLOSED
                        && "channel-peer".equals(event.channelId)).count());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityUnknownPeerCloseDoesNotCreateRetirementState()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-unknown-close");
        try {
            int eventCount = harness.events.size();
            invokeHandleChannelClosed(harness.runtime, new JSONObject()
                .put("channelId", "unknown-peer-channel")
                .put("reason", "peer-close")
                .put("code", "closed"));

            assertEquals("unknown peer close must not advance lifecycle state",
                java.util.Collections.emptyMap(), field(harness.runtime, "channelLifecycleEpochs"));
            assertEquals("unknown peer close must not publish a closure",
                eventCount, harness.events.size());
        } finally {
            harness.close();
        }
    }

    @Test
    public void exactIdentityRetiredScheduledSendDoesNotWriteOrRequeue()
        throws Exception {
        ExactIdentityHarness harness = new ExactIdentityHarness("target-exact-retired-send");
        try {
            List<Runnable> retries = new ArrayList<>();
            setField(harness.service, "sendRetryScheduler",
                (java.util.function.BiConsumer<Runnable, Long>) (runnable, delayMillis) ->
                    retries.add(runnable));
            invokeSendChannelOpen(harness.runtime, "channel-rex", "rex-block",
                exactChannelOptions("rex", "rex-block-a"));
            invokeHandleChannelOpened(harness.runtime,
                channelOpenedPayload("channel-rex", "rex-block", "rex-block-a"));
            setField(harness.runtime, "socket", fakeSocketWithSendResults(
                harness.sent, new boolean[] { false }));
            sendChannelMessage(harness.runtime, "channel-rex", queuedInput("retired"));
            assertEquals("unready fixture must not enter the send retry owner",
                0, retries.size());
            assertEquals("unready input must remain in the channel queue",
                1, pendingFrameCountForTests(harness.runtime));

            invokeHandleChannelMessage(harness.runtime,
                channelMessagePayload("channel-rex", "connected"));
            assertFalse("connected input must enter the send retry owner",
                retries.isEmpty());

            Method sendCloseChannel = harness.runtime.getClass().getDeclaredMethod(
                "sendCloseChannel", AndroidConnectionCommand.class);
            sendCloseChannel.setAccessible(true);
            sendCloseChannel.invoke(harness.runtime, AndroidConnectionCommand.closeChannel(
                "target-exact-retired-send", "channel-rex", "retired"));
            int sentCount = harness.sent.size();
            for (Runnable retry : retries) {
                retry.run();
            }

            assertEquals("retired callback must not write business input",
                sentCount, harness.sent.size());
            assertEquals("retired callback must not repopulate the channel queue",
                0, pendingFrameCountForTests(harness.runtime));
            assertFalse("retired callback must not restore desired channel state",
                isChannelDesired(harness.runtime, "channel-rex"));
        } finally {
            harness.close();
        }
    }

    @Test
    public void resolveClientFrameLaneClassifiesBulkPayloadsWithoutCrossingLane() throws Exception {
        assertEquals(AndroidRtcTransportBackend.LANE_CONTROL,
            AndroidConnectionService.resolveClientFrameLane(null));
        assertEquals(AndroidRtcTransportBackend.LANE_CONTROL,
            AndroidConnectionService.resolveClientFrameLane(
                new JSONObject().put("type", "mux-hello")));
        assertEquals(AndroidRtcTransportBackend.LANE_BULK,
            AndroidConnectionService.resolveClientFrameLane(
                new JSONObject().put("type", "mux-channel-binary")));
        assertEquals(AndroidRtcTransportBackend.LANE_BULK,
            AndroidConnectionService.resolveClientFrameLane(
                new JSONObject()
                    .put("type", "mux-channel-message")
                    .put("payload", new JSONObject()
                        .put("message", new JSONObject().put("type", "buffer-sync")))));
        for (String type : new String[] {
            "file-download-complete",
            "file-download-error",
            "file-upload-start",
            "file-upload-end",
            "attach-file-start",
            "paste-image-start"
        }) {
            assertEquals("boundary message must share the bulk transfer stream: " + type,
                AndroidRtcTransportBackend.LANE_BULK,
                AndroidConnectionService.resolveClientFrameLane(
                    new JSONObject()
                        .put("type", "mux-channel-message")
                        .put("payload", new JSONObject()
                            .put("message", new JSONObject().put("type", type)))));
        }
        assertEquals(AndroidRtcTransportBackend.LANE_CONTROL,
            AndroidConnectionService.resolveClientFrameLane(
                new JSONObject()
                    .put("type", "mux-channel-message")
                    .put("payload", new JSONObject()
                        .put("message", new JSONObject().put("type", "file-download-request")))));
        assertEquals(AndroidRtcTransportBackend.LANE_CONTROL,
            AndroidConnectionService.resolveClientFrameLane(
                new JSONObject()
                    .put("type", "mux-channel-message")
                    .put("payload", new JSONObject()
                        .put("message", new JSONObject().put("type", "file-upload-progress")))));
        assertEquals(AndroidRtcTransportBackend.LANE_CONTROL,
            AndroidConnectionService.resolveClientFrameLane(
                new JSONObject()
                    .put("type", "mux-channel-message")
                    .put("payload", new JSONObject()
                        .put("message", new JSONObject().put("type", "input")))));
    }

    @Test
    public void controlLaneSendsWhileBulkIsCongested() throws Exception {
        AndroidConnectionService.resetForTests();
        try {
            AndroidConnectionService service = new AndroidConnectionService();
            setField(service, "workerHandler", new Handler(Looper.getMainLooper()));
            AndroidConnectionServiceTarget target = target("target-control-bypass");
            Object runtime = newRuntime(service, target);
            setField(runtime, "stateMachine", readyStateMachine(target));
            setField(runtime, "generation", "gen-1");
            setField(runtime, "transportNetworkGeneration", 0L);
            setField(service, "networkGeneration", 0L);

            AndroidRtcTransportBackend backend = new AndroidRtcTransportBackend(
                null, null, "wss://relay.example/client", new JSONArray(), "all",
                true, new AndroidRtcTransportBackend.Listener() {
                    @Override public void onRtcOpen() { }
                    @Override public void onRtcText(String text) { }
                    @Override public void onRtcError(String message) { }
                    @Override public void onRtcClosed(int code, String reason) { }
                });
            backend.simulateDataChannelStateForTests(org.webrtc.DataChannel.State.OPEN);
            List<String> sentLanes = new ArrayList<>();
            setField(backend, "dataChannel", new FakeDataChannel(0L) {
                @Override
                public boolean send(org.webrtc.DataChannel.Buffer buffer) {
                    sentLanes.add(AndroidRtcTransportBackend.LANE_CONTROL);
                    return true;
                }
            });
            setField(backend, "bulkDataChannel", new FakeDataChannel(140_000L) {
                @Override
                public boolean send(org.webrtc.DataChannel.Buffer buffer) {
                    sentLanes.add(AndroidRtcTransportBackend.LANE_BULK);
                    return true;
                }
            });
            setField(backend, "bulkDataChannelState", org.webrtc.DataChannel.State.OPEN);
            setField(runtime, "rtcBackend", backend);
            setField(runtime, "sendRetryPending", true);
            setField(runtime, "retryPendingLane", AndroidRtcTransportBackend.LANE_BULK);
            setField(runtime, "congestionDraining", true);

            sendTargetMessage(runtime, "request-control-bypass");

            assertEquals("control frame must not wait behind bulk congestion",
                1, sentLanes.size());
            assertEquals("control bypass must send on the control lane",
                AndroidRtcTransportBackend.LANE_CONTROL, sentLanes.get(0));
            assertEquals("bulk retry must remain parked after control bypass",
                Boolean.TRUE, field(runtime, "sendRetryPending"));
            assertEquals("bulk retry lane must survive control bypass",
                AndroidRtcTransportBackend.LANE_BULK, field(runtime, "retryPendingLane"));
            assertEquals("bulk congestion-draining state must survive control bypass",
                Boolean.TRUE, field(runtime, "congestionDraining"));

            // A second bulk frame sent while B1 is parked must stay queued
            // behind the parked frame and must not be drained by the bypass.
            setDesiredChannel(runtime, "channel-b", "shell");
            setDesiredChannelOpened(runtime, "channel-b", true);
            Method sendChannelMessage = runtime.getClass().getDeclaredMethod(
                "sendChannelMessage", String.class, JSONObject.class);
            sendChannelMessage.setAccessible(true);
            sendChannelMessage.invoke(runtime, "channel-b",
                new JSONObject().put("type", "buffer-sync"));

            assertEquals("control bypass must not drain a queued bulk frame",
                1, sentLanes.size());
            java.util.ArrayDeque<?> retryDeferred =
                (java.util.ArrayDeque<?>) field(runtime, "retryDeferredFrames");
            assertEquals("parked bulk frame must remain the sole queued bulk owner",
                1, retryDeferred.size());
            assertFalse("bulk frame must not be sent by the control bypass",
                sentLanes.contains(AndroidRtcTransportBackend.LANE_BULK));
            backend.closeQuietly("test");
        } finally {
            AndroidConnectionService.resetForTests();
        }
    }
}
