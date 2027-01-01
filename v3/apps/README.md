# zterm v3 apps (Skeleton / Thin Dumb PEPs)

This directory is the single AppSDK `skeleton` root declared in `v3/.appsdk/project.json`.

Planned thin host shells:
- `zterm-bin/` (M3): unified Rust binary (`zterm` CLI, `zterm daemon`, `zterm relay`)
- `android/` (M4): Capacitor shell + `AndroidConnectionService.java` flow watermark bridge
- `mac/` (M4): Electron shell + persistent Keychain signing
- `win/` (M4): Electron shell + WezTerm/Windows native bridge
- `ios/` (Phase 2 skeleton): Capacitor + C-ABI bridge
- `harmony/` (Phase 2 skeleton): ArkTS + C-ABI bridge

All policy decisions reside exclusively in `../chips/` and `../config/`. Host shells emit typed intents and execute verified outcomes only.
