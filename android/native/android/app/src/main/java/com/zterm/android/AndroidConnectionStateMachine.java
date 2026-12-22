// @policy-table
package com.zterm.android;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

/**
 * Pure table-driven AndroidConnectionService state machine.
 *
 * Transition selection (from-state, event, guard) is declared in the JSON
 * policy table and evaluated fail-closed by {@link AndroidPolicyTable}.
 * Action values map to typed effects below; effects hold only mechanical
 * snapshot projection and side-effect dispatch.
 */
public final class AndroidConnectionStateMachine {
    public interface Listener {
        void onSnapshot(AndroidConnectionServiceSnapshot snapshot);
    }

    private static final class MachineState {
        final Set<String> retiredGenerations = new HashSet<>();
        AndroidConnectionServiceSnapshot snapshot = AndroidConnectionServiceSnapshot.empty();
        int consecutiveHeartbeatMisses = 0;
    }

    private static final int HEARTBEAT_MISSES_BEFORE_RECONNECT = 3;
    private static final long INITIAL_BACKOFF_MS = 1_000L;
    private static final String CONNECTED_STATES = "['MUX_READY', 'CHANNELS_READY', 'HEALTHY']";

    private static final AndroidPolicyTable POLICY = AndroidPolicyTable.fromJson("""
        {
          "transitions": {
            "rows": [
              {"when": "eventType == 'BIND_TARGET' && targetPresent", "result": "BIND_TARGET"},
              {"when": "eventType == 'SET_ROUTE_POLICY' && policyPresent", "result": "SET_ROUTE_POLICY"},
              {"when": "eventType == 'RELEASE_TARGET'", "result": "RELEASE_TARGET"},
              {"when": "eventType == 'TRANSPORT_OPENING' && state in ['RESOLVING_TARGET', 'BACKOFF_RECONNECT'] && generationNotNull && generationNotRetired", "result": "TRANSPORT_OPENING"},
              {"when": "eventType == 'MUX_READY' && state in ['CONNECTING', 'MUX_READY'] && activeGeneration", "result": "MUX_READY"},
              {"when": "eventType == 'CHANNEL_OPENED' && state in CONNECTED_STATES && activeGeneration && channelIdPresent && sessionNamePresent", "result": "CHANNEL_OPENED"},
              {"when": "eventType == 'CHANNEL_CLOSED' && activeGeneration && channelIdPresent", "result": "CHANNEL_CLOSED"},
              {"when": "eventType == 'HEARTBEAT_PONG' && state in CONNECTED_STATES && activeGeneration", "result": "HEARTBEAT_PONG"},
              {"when": "eventType == 'SERVER_ACTIVITY' && state in CONNECTED_STATES && activeGeneration", "result": "SERVER_ACTIVITY"},
              {"when": "eventType == 'TRANSPORT_RESOLVED' && activeGeneration", "result": "TRANSPORT_RESOLVED"},
              {"when": "eventType == 'TRANSPORT_FLOW_CHANGED' && activeGeneration", "result": "TRANSPORT_FLOW_CHANGED"},
              {"when": "eventType == 'HEARTBEAT_MISSED' && state in CONNECTED_STATES && activeGeneration && heartbeatBelowThreshold", "result": "HEARTBEAT_MISSED_INCREMENT"},
              {"when": "eventType == 'HEARTBEAT_MISSED' && state in CONNECTED_STATES && activeGeneration", "result": "HEARTBEAT_MISSED_RETIRE"},
              {"when": "eventType == 'TRANSPORT_FAILURE' && activeGeneration", "result": "TRANSPORT_FAILURE"},
              {"when": "eventType == 'AUTHENTICATION_FAILURE' && activeGeneration", "result": "AUTHENTICATION_FAILURE"},
              {"when": "eventType == 'TERMINAL_FAILURE' && activeGeneration", "result": "TERMINAL_FAILURE"},
              {"when": "eventType == 'RECONNECT_ATTEMPT' && state == 'BACKOFF_RECONNECT'", "result": "RESOLVE_TARGET"},
              {"when": "eventType == 'BACKOFF_TIMER_FIRED' && state == 'BACKOFF_RECONNECT'", "result": "RESOLVE_TARGET"}
            ]
          }
        }
        """.replace("CONNECTED_STATES", CONNECTED_STATES));

    private enum TransitionAction {
        BIND_TARGET {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        SET_ROUTE_POLICY {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.snapshot = m.snapshot.toBuilder().route(e.policy).build();
            }
        },
        RELEASE_TARGET {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        TRANSPORT_OPENING {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        MUX_READY {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .error(null)
                        .muxReadyPayloadJson(e.muxReadyPayloadJson)
                        .build(),
                    AndroidConnectionServiceSnapshot.State.MUX_READY);
            }
        },
        CHANNEL_OPENED {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                List<AndroidConnectionServiceSnapshot.Channel> current = m.snapshot.channels;
                int matchIndex = IntStream.range(0, current.size())
                    .filter(index -> current.get(index).channelId.equals(e.channelId))
                    .findFirst()
                    .orElse(current.size());
                AndroidConnectionServiceSnapshot.Channel opened = new AndroidConnectionServiceSnapshot.Channel(
                    e.channelId,
                    AndroidConnectionServiceSnapshot.Channel.State.OPEN,
                    e.sessionName,
                    e.stableId);
                int nextSize = current.size() + (matchIndex == current.size() ? 1 : 0);
                List<AndroidConnectionServiceSnapshot.Channel> channels = IntStream.range(0, nextSize)
                    .mapToObj(index -> index == matchIndex ? opened : current.get(index))
                    .collect(Collectors.toList());
                long activityAt = Optional.ofNullable(e.atMillis).orElse(now);
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .channels(channels)
                        .lastActivityAt(activityAt)
                        .error(null)
                        .build(),
                    AndroidConnectionServiceSnapshot.State.CHANNELS_READY);
            }
        },
        CHANNEL_CLOSED {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                List<AndroidConnectionServiceSnapshot.Channel> closedChannels = m.snapshot.channels.stream()
                    .map(ch -> ch.channelId.equals(e.channelId)
                        ? new AndroidConnectionServiceSnapshot.Channel(
                            ch.channelId,
                            AndroidConnectionServiceSnapshot.Channel.State.CLOSED,
                            ch.sessionName,
                            ch.stableId)
                        : ch)
                    .collect(Collectors.toList());
                m.snapshot = m.snapshot.toBuilder()
                    .channels(closedChannels)
                    .lastActivityAt(now)
                    .build();
            }
        },
        HEARTBEAT_PONG {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.consecutiveHeartbeatMisses = 0;
                long pongAt = Optional.ofNullable(e.atMillis).orElse(now);
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder()
                        .lastHeartbeatAt(pongAt)
                        .lastActivityAt(pongAt)
                        .error(null)
                        .build(),
                    AndroidConnectionServiceSnapshot.State.HEALTHY);
            }
        },
        SERVER_ACTIVITY {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.consecutiveHeartbeatMisses = 0;
                m.snapshot = m.snapshot.toBuilder()
                    .lastActivityAt(Optional.ofNullable(e.atMillis).orElse(now))
                    .error(null)
                    .build();
            }
        },
        TRANSPORT_RESOLVED {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.snapshot = m.snapshot.toBuilder()
                    .resolvedPath(e.resolvedPath)
                    .resolvedRelayTransport(e.resolvedRelayTransport)
                    .resolvedEndpoint(e.resolvedEndpoint)
                    .routeDiagnostics(m.snapshot.routeDiagnostics)
                    .selectedIcePairJson(e.selectedIcePairJson)
                    .build();
            }
        },
        TRANSPORT_FLOW_CHANGED {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.snapshot = m.snapshot.toBuilder()
                    .transportFlow(e.flowObservation)
                    .build();
            }
        },
        HEARTBEAT_MISSED_INCREMENT {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.consecutiveHeartbeatMisses += 1;
            }
        },
        HEARTBEAT_MISSED_RETIRE {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        TRANSPORT_FAILURE {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        AUTHENTICATION_FAILURE {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        TERMINAL_FAILURE {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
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
            }
        },
        RESOLVE_TARGET {
            @Override
            void apply(MachineState m, AndroidConnectionServiceEvent e, long now) {
                m.snapshot = copyWithState(
                    m.snapshot.toBuilder().nextRetryAt(null).error(null).build(),
                    AndroidConnectionServiceSnapshot.State.RESOLVING_TARGET);
            }
        };

        abstract void apply(MachineState m, AndroidConnectionServiceEvent e, long now);
    }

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
        Optional.ofNullable(diagnostics).ifPresent(values -> {
            machine.snapshot = machine.snapshot.toBuilder().routeDiagnostics(values).build();
            publish();
        });
    }

    public synchronized List<AndroidConnectionServiceSnapshot.RouteDiagnostic> routeDiagnostics() {
        return machine.snapshot.routeDiagnostics;
    }

    /**
     * Evaluates the declarative transition table fail-closed.
     * @return true if a rule matched and transitioned; false with zero side effects otherwise.
     */
    public synchronized boolean dispatch(AndroidConnectionServiceEvent event, long nowMillis) {
        return Optional.ofNullable(event)
            .filter(e -> e.type != null)
            .flatMap(e -> POLICY.tryAction("transitions", transitionFacts(machine, e)))
            .map(TransitionAction::valueOf)
            .map(action -> {
                action.apply(machine, event, nowMillis);
                publish();
                return true;
            })
            .orElse(false);
    }

    private static Map<String, Object> transitionFacts(MachineState m, AndroidConnectionServiceEvent e) {
        boolean generationNotNull = e.generation != null;
        boolean snapshotGenerationNotNull = m.snapshot.generation != null;
        boolean generationNotRetired = generationNotNull && !m.retiredGenerations.contains(e.generation);
        boolean activeGeneration = snapshotGenerationNotNull && generationNotRetired
            && m.snapshot.generation.equals(e.generation);
        return AndroidRouteHostFacts.facts(
            "state", m.snapshot.state.name(),
            "eventType", e.type.name(),
            "targetPresent", e.target != null,
            "policyPresent", e.policy != null,
            "generationNotNull", generationNotNull,
            "generationNotRetired", generationNotRetired,
            "activeGeneration", activeGeneration,
            "channelIdPresent", e.channelId != null && !e.channelId.trim().isEmpty(),
            "sessionNamePresent", e.sessionName != null && !e.sessionName.trim().isEmpty(),
            "heartbeatBelowThreshold", (m.consecutiveHeartbeatMisses + 1) < HEARTBEAT_MISSES_BEFORE_RECONNECT
        );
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
        return Optional.ofNullable(message)
            .filter(value -> !value.trim().isEmpty())
            .orElse(fallback);
    }

    private void publish() {
        Optional.ofNullable(listener).ifPresent(sink -> sink.onSnapshot(machine.snapshot));
    }
}
