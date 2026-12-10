package com.zterm.android;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Pure table-driven AndroidConnectionService state machine.
 *
 * All transitions are declared in the static TRANSITIONS table and evaluated
 * fail-closed via evaluateTable(): undeclared (state, event) edges or stale
 * generations return false with zero side effects.
 */
public final class AndroidConnectionStateMachine {
    public interface Listener {
        void onSnapshot(AndroidConnectionServiceSnapshot snapshot);
    }

    private interface Guard {
        boolean test(MachineState machine, AndroidConnectionServiceEvent event, long nowMillis);
    }

    private interface Reducer {
        void apply(MachineState machine, AndroidConnectionServiceEvent event, long nowMillis);
    }

    private static final class TransitionRule {
        final Set<AndroidConnectionServiceSnapshot.State> fromStates; // null = wildcard '*'
        final AndroidConnectionServiceEvent.Type on;
        final Guard guard;
        final Reducer reduce;

        TransitionRule(
            Set<AndroidConnectionServiceSnapshot.State> fromStates,
            AndroidConnectionServiceEvent.Type on,
            Guard guard,
            Reducer reduce) {
            this.fromStates = fromStates;
            this.on = on;
            this.guard = guard;
            this.reduce = reduce;
        }
    }

    private static final class MachineState {
        final Set<String> retiredGenerations = new HashSet<>();
        AndroidConnectionServiceSnapshot snapshot = AndroidConnectionServiceSnapshot.empty();
        int consecutiveHeartbeatMisses = 0;
    }

    private static final int HEARTBEAT_MISSES_BEFORE_RECONNECT = 3;
    private static final long INITIAL_BACKOFF_MS = 1_000L;

    private static final Set<AndroidConnectionServiceSnapshot.State> ANY_STATE = null;
    private static final Set<AndroidConnectionServiceSnapshot.State> CONNECTED_STATES =
        Collections.unmodifiableSet(EnumSet.of(
            AndroidConnectionServiceSnapshot.State.MUX_READY,
            AndroidConnectionServiceSnapshot.State.CHANNELS_READY,
            AndroidConnectionServiceSnapshot.State.HEALTHY));
    private static final Set<AndroidConnectionServiceSnapshot.State> OPENING_ALLOWED_STATES =
        Collections.unmodifiableSet(EnumSet.of(
            AndroidConnectionServiceSnapshot.State.RESOLVING_TARGET,
            AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT));
    private static final Set<AndroidConnectionServiceSnapshot.State> MUX_READY_ALLOWED_STATES =
        Collections.unmodifiableSet(EnumSet.of(
            AndroidConnectionServiceSnapshot.State.CONNECTING,
            AndroidConnectionServiceSnapshot.State.MUX_READY));
    private static final Set<AndroidConnectionServiceSnapshot.State> BACKOFF_ONLY =
        Collections.unmodifiableSet(EnumSet.of(
            AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT));

    private static final Guard ALWAYS = (m, e, now) -> true;
    private static final Guard ACTIVE_GENERATION = (m, e, now) ->
        e.generation != null
            && m.snapshot.generation != null
            && m.snapshot.generation.equals(e.generation)
            && !m.retiredGenerations.contains(e.generation);

    private static final List<TransitionRule> TRANSITIONS = Collections.unmodifiableList(Arrays.asList(
        // BIND_TARGET
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.BIND_TARGET,
            (m, e, now) -> e.target != null,
            (m, e, now) -> {
                m.snapshot = new AndroidConnectionServiceSnapshot.Builder(
                    AndroidConnectionServiceSnapshot.State.RESOLVING_TARGET)
                    .target(e.target)
                    .route(m.snapshot.route)
                    .resolvedPath(null)
                    .resolvedRelayTransport(null)
                    .resolvedEndpoint(null)
                    .selectedIcePairJson(null)
                    .build();
                m.retiredGenerations.clear();
                m.consecutiveHeartbeatMisses = 0;
            }),

        // SET_ROUTE_POLICY
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.SET_ROUTE_POLICY,
            (m, e, now) -> e.policy != null,
            (m, e, now) -> {
                m.snapshot = m.snapshot.toBuilder().route(e.policy).build();
            }),

        // RELEASE_TARGET
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.RELEASE_TARGET,
            ALWAYS,
            (m, e, now) -> {
                AndroidConnectionServiceRoutePolicy route = m.snapshot.route;
                m.snapshot = new AndroidConnectionServiceSnapshot.Builder(
                    AndroidConnectionServiceSnapshot.State.IDLE)
                    .route(route)
                    .resolvedPath(null)
                    .resolvedRelayTransport(null)
                    .resolvedEndpoint(null)
                    .selectedIcePairJson(null)
                    .build();
                m.retiredGenerations.clear();
                m.consecutiveHeartbeatMisses = 0;
            }),

        // TRANSPORT_OPENING
        new TransitionRule(
            OPENING_ALLOWED_STATES,
            AndroidConnectionServiceEvent.Type.TRANSPORT_OPENING,
            (m, e, now) -> e.generation != null && !m.retiredGenerations.contains(e.generation),
            (m, e, now) -> {
                m.consecutiveHeartbeatMisses = 0;
                AndroidConnectionServiceSnapshot updated = m.snapshot.toBuilder()
                    .generation(e.generation)
                    .muxReadyPayloadJson(null)
                    .nextRetryAt(null)
                    .error(null)
                    .transportFlow(null)
                    .resolvedPath(null)
                    .resolvedRelayTransport(null)
                    .resolvedEndpoint(null)
                    .selectedIcePairJson(null)
                    .build();
                m.snapshot = copyWithState(updated, AndroidConnectionServiceSnapshot.State.CONNECTING);
            }),

        // MUX_READY
        new TransitionRule(
            MUX_READY_ALLOWED_STATES,
            AndroidConnectionServiceEvent.Type.MUX_READY,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .error(null)
                        .muxReadyPayloadJson(e.muxReadyPayloadJson)
                        .build(),
                    AndroidConnectionServiceSnapshot.State.MUX_READY);
            }),

        // CHANNEL_OPENED
        new TransitionRule(
            CONNECTED_STATES,
            AndroidConnectionServiceEvent.Type.CHANNEL_OPENED,
            (m, e, now) -> ACTIVE_GENERATION.test(m, e, now)
                && e.channelId != null && !e.channelId.trim().isEmpty()
                && e.sessionName != null && !e.sessionName.trim().isEmpty(),
            (m, e, now) -> {
                List<AndroidConnectionServiceSnapshot.Channel> channels = new ArrayList<>(m.snapshot.channels);
                int idx = 0;
                while (idx < channels.size() && !channels.get(idx).channelId.equals(e.channelId)) {
                    idx += 1;
                }
                AndroidConnectionServiceSnapshot.Channel opened = new AndroidConnectionServiceSnapshot.Channel(
                    e.channelId,
                    AndroidConnectionServiceSnapshot.Channel.State.OPEN,
                    e.sessionName,
                    e.stableId);
                if (idx == channels.size()) {
                    channels.add(opened);
                } else {
                    channels.set(idx, opened);
                }
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .channels(channels)
                        .lastActivityAt(e.atMillis == null ? now : e.atMillis)
                        .error(null)
                        .build(),
                    AndroidConnectionServiceSnapshot.State.CHANNELS_READY);
            }),

        // CHANNEL_CLOSED
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.CHANNEL_CLOSED,
            (m, e, now) -> ACTIVE_GENERATION.test(m, e, now)
                && e.channelId != null && !e.channelId.trim().isEmpty(),
            (m, e, now) -> {
                List<AndroidConnectionServiceSnapshot.Channel> closedChannels = new ArrayList<>();
                for (AndroidConnectionServiceSnapshot.Channel ch : m.snapshot.channels) {
                    if (ch.channelId.equals(e.channelId)) {
                        closedChannels.add(new AndroidConnectionServiceSnapshot.Channel(
                            ch.channelId,
                            AndroidConnectionServiceSnapshot.Channel.State.CLOSED,
                            ch.sessionName,
                            ch.stableId));
                    } else {
                        closedChannels.add(ch);
                    }
                }
                m.snapshot = m.snapshot.toBuilder().channels(closedChannels).lastActivityAt(now).build();
            }),

        // HEARTBEAT_PONG
        new TransitionRule(
            CONNECTED_STATES,
            AndroidConnectionServiceEvent.Type.HEARTBEAT_PONG,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.consecutiveHeartbeatMisses = 0;
                long pongAt = e.atMillis == null ? now : e.atMillis;
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .lastHeartbeatAt(pongAt)
                        .lastActivityAt(pongAt)
                        .error(null)
                        .build(),
                    AndroidConnectionServiceSnapshot.State.HEALTHY);
            }),

        // SERVER_ACTIVITY
        new TransitionRule(
            CONNECTED_STATES,
            AndroidConnectionServiceEvent.Type.SERVER_ACTIVITY,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = m.snapshot.toBuilder()
                    .lastActivityAt(e.atMillis == null ? now : e.atMillis)
                    .error(null)
                    .build();
            }),

        // TRANSPORT_RESOLVED
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.TRANSPORT_RESOLVED,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.snapshot = m.snapshot.toBuilder()
                    .resolvedPath(e.resolvedPath)
                    .resolvedRelayTransport(e.resolvedRelayTransport)
                    .resolvedEndpoint(e.resolvedEndpoint)
                    .routeDiagnostics(m.snapshot.routeDiagnostics)
                    .selectedIcePairJson(e.selectedIcePairJson)
                    .build();
            }),

        // TRANSPORT_FLOW_CHANGED
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.TRANSPORT_FLOW_CHANGED,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.snapshot = m.snapshot.toBuilder()
                    .transportFlow(e.flowObservation)
                    .build();
            }),

        // HEARTBEAT_MISSED (below threshold: increment only)
        new TransitionRule(
            CONNECTED_STATES,
            AndroidConnectionServiceEvent.Type.HEARTBEAT_MISSED,
            (m, e, now) -> ACTIVE_GENERATION.test(m, e, now)
                && (m.consecutiveHeartbeatMisses + 1) < HEARTBEAT_MISSES_BEFORE_RECONNECT,
            (m, e, now) -> {
                m.consecutiveHeartbeatMisses += 1;
            }),

        // HEARTBEAT_MISSED (threshold reached -> BACKOFF_RECONNECT)
        new TransitionRule(
            CONNECTED_STATES,
            AndroidConnectionServiceEvent.Type.HEARTBEAT_MISSED,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.retiredGenerations.add(e.generation);
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = new AndroidConnectionServiceSnapshot.Builder(
                    AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT)
                    .target(m.snapshot.target)
                    .route(m.snapshot.route)
                    .lastActivityAt(now)
                    .nextRetryAt(now + INITIAL_BACKOFF_MS)
                    .error(new AndroidConnectionServiceSnapshot.ErrorValue(
                        "heartbeat-timeout", "mux heartbeat budget exhausted"))
                    .build();
            }),

        // TRANSPORT_FAILURE -> BACKOFF_RECONNECT
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.TRANSPORT_FAILURE,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.retiredGenerations.add(e.generation);
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = new AndroidConnectionServiceSnapshot.Builder(
                    AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT)
                    .target(m.snapshot.target)
                    .route(m.snapshot.route)
                    .lastActivityAt(now)
                    .nextRetryAt(now + INITIAL_BACKOFF_MS)
                    .error(new AndroidConnectionServiceSnapshot.ErrorValue(
                        "transport", safeMessage(e.message, "physical transport failed")))
                    .routeDiagnostics(e.routeDiagnostics)
                    .build();
            }),

        // AUTHENTICATION_FAILURE -> AUTHENTICATION_ERROR
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.AUTHENTICATION_FAILURE,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.retiredGenerations.add(e.generation);
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .generation(null)
                        .nextRetryAt(null)
                        .error(new AndroidConnectionServiceSnapshot.ErrorValue(
                            "authentication", safeMessage(e.message, "authentication rejected")))
                        .build(),
                    AndroidConnectionServiceSnapshot.State.AUTHENTICATION_ERROR);
            }),

        // TERMINAL_FAILURE -> TERMINAL_ERROR
        new TransitionRule(
            ANY_STATE,
            AndroidConnectionServiceEvent.Type.TERMINAL_FAILURE,
            ACTIVE_GENERATION,
            (m, e, now) -> {
                m.retiredGenerations.add(e.generation);
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .generation(null)
                        .nextRetryAt(null)
                        .error(new AndroidConnectionServiceSnapshot.ErrorValue(
                            "terminal", safeMessage(e.message, "terminal failure")))
                        .build(),
                    AndroidConnectionServiceSnapshot.State.TERMINAL_ERROR);
            }),

        // RECONNECT_ATTEMPT / BACKOFF_TIMER_FIRED -> RESOLVING_TARGET
        new TransitionRule(
            BACKOFF_ONLY,
            AndroidConnectionServiceEvent.Type.RECONNECT_ATTEMPT,
            ALWAYS,
            (m, e, now) -> {
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder().nextRetryAt(null).error(null).build(),
                    AndroidConnectionServiceSnapshot.State.RESOLVING_TARGET);
            }),
        new TransitionRule(
            BACKOFF_ONLY,
            AndroidConnectionServiceEvent.Type.BACKOFF_TIMER_FIRED,
            ALWAYS,
            (m, e, now) -> {
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder().nextRetryAt(null).error(null).build(),
                    AndroidConnectionServiceSnapshot.State.RESOLVING_TARGET);
            })
    ));

    private final Listener listener;
    private final MachineState machine = new MachineState();

    public AndroidConnectionStateMachine(Listener listener) {
        this.listener = listener;
    }

    public synchronized AndroidConnectionServiceSnapshot readSnapshot() {
        return machine.snapshot;
    }

    public synchronized void injectRouteDiagnostics(
        List<AndroidConnectionServiceSnapshot.RouteDiagnostic> diagnostics) {
        if (diagnostics == null) return;
        machine.snapshot = machine.snapshot.toBuilder().routeDiagnostics(diagnostics).build();
        publish();
    }

    public synchronized List<AndroidConnectionServiceSnapshot.RouteDiagnostic> routeDiagnostics() {
        return machine.snapshot.routeDiagnostics;
    }

    /**
     * Evaluates the static TRANSITIONS table fail-closed.
     * @return true if a rule matched and transitioned; false with zero side effects otherwise.
     */
    public synchronized boolean dispatch(AndroidConnectionServiceEvent event, long nowMillis) {
        if (event == null || event.type == null) return false;
        for (TransitionRule rule : TRANSITIONS) {
            if (rule.on != event.type) continue;
            if (rule.fromStates != null && !rule.fromStates.contains(machine.snapshot.state)) continue;
            if (!rule.guard.test(machine, event, nowMillis)) continue;
            rule.reduce.apply(machine, event, nowMillis);
            publish();
            return true;
        }
        return false;
    }

    private static AndroidConnectionServiceSnapshot copyWithState(
        AndroidConnectionServiceSnapshot source,
        AndroidConnectionServiceSnapshot.State state) {
        return new AndroidConnectionServiceSnapshot.Builder(state)
            .generation(source.generation)
            .target(source.target)
            .route(source.route)
            .channels(source.channels)
            .lastHeartbeatAt(source.lastHeartbeatAt)
            .lastActivityAt(source.lastActivityAt)
            .nextRetryAt(source.nextRetryAt)
            .error(source.error)
            .muxReadyPayloadJson(source.muxReadyPayloadJson)
            .routeDiagnostics(source.routeDiagnostics)
            .resolvedPath(source.resolvedPath)
            .resolvedRelayTransport(source.resolvedRelayTransport)
            .resolvedEndpoint(source.resolvedEndpoint)
            .selectedIcePairJson(source.selectedIcePairJson)
            .transportFlow(source.transportFlow)
            .build();
    }

    private static String safeMessage(String message, String fallback) {
        return message == null || message.trim().isEmpty() ? fallback : message;
    }

    private void publish() {
        if (listener != null) listener.onSnapshot(machine.snapshot);
    }
}
