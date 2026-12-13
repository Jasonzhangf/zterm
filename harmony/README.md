# ZTerm for HarmonyOS

The Stage application uses ArkWeb to render the same React entry, terminal and
session logic as the Android application. The Harmony build reads its identity
from AppScope/app.json5. It excludes Android APK installation, automatic update
checks and the Android permission checklist. Use a signed HAP for upgrades.

## Build on macOS

Install the workspace's pnpm version, Node, Rust with wasm32-unknown-unknown,
and DevEco Studio 6.1.1 with the HarmonyOS API 24 SDK. From the repository root
run the following commands.

```sh
pnpm install --frozen-lockfile
cp -n harmony/build-profile.example.json5 harmony/build-profile.json5
pnpm --dir android exec vite build --config ../harmony/scripts/vite.config.ts
node --test harmony/tests/web/*.test.mjs harmony/tests/input/*.test.mjs
pnpm --dir android exec vitest run --config ../harmony/tests/web/vitest.config.ts ../harmony/tests/web/theme-bridge.test.tsx
pnpm --dir android exec tsc --noEmit -p ../harmony/tests/web/tsconfig.json
```

The Vite configuration uses the Android build plugins and published wterm
packages. It generates entry/src/main/resources/rawfile/web under harmony/.
The asset check verifies relative references, dynamic chunks, embedded
WebAssembly and terminal character readback. Rebuild these assets after changes
to the Web application or the native application identity.

Open harmony/ in DevEco Studio. For a test device configure automatic signing
in Project Structure / Signing Configs and associate the default product with
the generated signing configuration. Keep build-profile.json5 local. It can
contain signing credentials. The checked-in example must remain unsigned.

```sh
cd harmony
export DEVECO_STUDIO_HOME=/Applications/DevEco-Studio.app/Contents
export JAVA_HOME="$DEVECO_STUDIO_HOME/jbr/Contents/Home"
export DEVECO_NODE_HOME="$DEVECO_STUDIO_HOME/tools/node"
export DEVECO_SDK_HOME="$DEVECO_STUDIO_HOME/sdk"
export PATH="$JAVA_HOME/bin:$DEVECO_NODE_HOME/bin:$DEVECO_STUDIO_HOME/tools/hvigor/bin:$DEVECO_SDK_HOME/default/openharmony/toolchains:$PATH"
hvigorw assembleHap --mode module -p module=entry@default -p product=default -p buildMode=debug --no-daemon
```

## Device regression

Use an unlocked, authorized test device. Select the exact target reported by
`hdc list targets`. For wireless debugging, first run `hdc tconn IP:port`
with the address shown in Wireless debugging. Installation replaces the app
and restarts it. Use a dedicated test account for network tests.

```sh
hdc -t "$TARGET" install -r "$PWD/entry/build/default/outputs/default/entry-default-signed.hap"
bash tests/launch.sh "$TARGET"
```

The launch check expects a fresh start at the connections page. It must fail
if the logo stays visible. A successful ability launch alone does not verify
the React application. Check Settings for the HarmonyOS version, then compare
the system bars with the app header in both themes. On the portrait test phone,
capture each state with the keyboard closed and run the following with Pillow.

```sh
python3 tests/system-bars.py dark /path/to/dark.jpg
python3 tests/system-bars.py light /path/to/light.jpg
```

## Runtime boundaries

EntryAbility loads pages/Index. The top-level document and module requests use
the same local origin, http://zterm.localhost/. ArkWeb serves the bundle through
onInterceptRequest without a local HTTP listener. Direct resource:// module
loads are blocked by CORS on the test phone. File access remains disabled.
The browser transport uses the existing non-Android traversal implementation.
Test terminal echo, IME, reconnection and streaming separately on physical
devices. A visible host directory does not prove a working terminal or stream.

The existing Web theme owner calls `ZTermSystemBars.setLight` after writing its
CSS palette. A document-start adapter reads that palette and forwards it through
the local-origin-only `ZTermHarmonySystemBars.applyTheme` proxy. The native page
serializes updates to system bar icon colors, bar backgrounds, the window
background and the ArkUI/Web background. It keeps the SDK's non-immersive safe
area and keyboard resizing; it adds no second inset or theme preference.
Native failures are reported in hilog as `Cannot apply system bar theme`.
Web tests cover notification and ordering. The signed-device gate must still
check both themes, rapid theme changes, background/foreground return, readable
status/navigation icons and the bottom safe area with the keyboard closed/open.
