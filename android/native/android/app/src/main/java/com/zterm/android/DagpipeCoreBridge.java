package com.zterm.android;

public final class DagpipeCoreBridge {
    static {
        System.loadLibrary("zterm_dagpipe");
    }

    private DagpipeCoreBridge() {
    }

    public static native String inspectDagpipe();
    public static native String compilePhase0();
    public static native String compileAllDagpipePhases();
    public static native String runPhase2Relay(String inputJson);
    public static native String runPhase2DaemonConnection(String inputJson);
    public static native String runPhase3Upload(String inputJson);
    public static native String runPhase3Attachment(String inputJson);
    public static native String runPhase3Screenshot(String inputJson);
    public static native String runPhase4RemoteWindow(String inputJson);
    public static native String runPhase5ShellLifecycle(String inputJson);
    public static native String runPhase5PreviewLattice(String inputJson);
    public static native String runPhase6Composition(String inputJson);
    public static native String runPhase6Control(String inputJson);
    public static native String runPhase6ConfigExport(String inputJson);
    public static native String runPhase6ConfigImport(String inputJson);
    public static native String runPhase7Release(String inputJson);
    public static native String runPhase7Update(String inputJson);
    public static native String runPhase7Debug(String inputJson);
    public static native String validatePolicyTable(String specJson);
    public static native String evaluatePolicyTable(String specJson, String tableName, String factsJson);
}
