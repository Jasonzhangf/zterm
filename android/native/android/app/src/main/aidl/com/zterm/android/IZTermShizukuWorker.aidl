package com.zterm.android;

interface IZTermShizukuWorker {
    String startWorker(int preferredPort);
    String grantSecureSettingsAndEnableAccessibility(String packageName, String componentName);
    void destroy();
}
