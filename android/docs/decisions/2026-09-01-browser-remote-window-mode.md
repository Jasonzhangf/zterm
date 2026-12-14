# Browser remote-window mode

## Decision

The Android workspace picker offers Browser alongside TUI and Stream. After
the user chooses a host, the picker lists its existing browser windows using
the shared `isRemoteWindowBrowserTarget` classifier. Selecting a window binds
it to the originating pane through the existing remote-window media path.
Restoration checks the saved identity against a fresh host catalog.

## Interaction boundary

- touch display adjustment and fullscreen projection remain local client behavior;
- phone and tablet two-finger scroll uses the existing remote input action path;
- browser pinch is a browser-only page zoom command. On a confirmed macOS Host,
  the client sends a directed Cmd +/- key event and shows the stepped webpage
  zoom level. This is an explicit keyboard command, not native macOS touch or
  HID emulation. Unknown and non-macOS Host platforms report that webpage zoom
  is unavailable and send no zoom command. Ordinary application windows keep
  local projection pinch behavior.
- closing the overlay stops only the remote-window stream;
- workspace pane, focus, labels, and explicit content close are controlled by
  the workspace owner. An unfocused pane projects video only and clears its
  input, keyboard, PiP, and transient toolbar ownership;
- closing a pane leaves the host browser and its profile running;
- CDP target mapping and UA control are a later typed control-plane extension;
  they must not enter the video frame or remote-window input payload.

## Ownership

`daemon.remote_window_stream` remains the catalog, capture, WebRTC, and cleanup
owner. The workspace owns pane selection and persistence. The overlay owns
browser gestures and the projection into that pane.

## Verification

- the browser picker accepts supported browser windows, including Chrome and
  Safari, and rejects unrelated windows and displays;
- a missing or ambiguous saved target requires an explicit selection;
- browser pinch on a confirmed macOS Host sends one Cmd +/- remote key action per
  classified pinch; ordinary App windows and unsupported/unknown Host platforms
  do not receive webpage zoom commands;
- existing remote-window runtime and type-check gates remain green.
