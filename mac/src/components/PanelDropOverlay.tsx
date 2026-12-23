// @policy-table
import {
  resolvePanelDropLabel,
  shouldShowPanelDropOverlay,
  type PanelDropAction,
} from '../app/operators/panel-drop-policy';

export interface PanelDropOverlayProps {
  readonly active: boolean;
  readonly action: PanelDropAction;
  readonly label?: string;
  readonly targetTitle?: string;
}

export function PanelDropOverlay({
  active,
  action,
  label,
  targetTitle,
}: PanelDropOverlayProps) {
return (!active || !shouldShowPanelDropOverlay(action)) ? (() => {
    return null;
  })() : (() => {
const badgeText = label?.trim() || resolvePanelDropLabel(action, targetTitle);
return (
    <div
      className="zterm-panel-drop-overlay"
      data-testid="zterm-panel-drop-overlay"
      data-drop-action={action}
      aria-hidden="true"
    >
      <div className="zterm-panel-drop-overlay__badge">{badgeText}</div>
    </div>
  );
})();
}
