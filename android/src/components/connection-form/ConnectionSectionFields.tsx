import { useState, type Ref } from 'react';
import { DEFAULT_BRIDGE_PORT } from '../../lib/mobile-config';
import { ConnectionSection, FieldLabel, inputStyle } from './ConnectionSection';
import { AmbientButton, AmbientInput } from '../ambient';

interface ConnectionSectionFieldsProps {
  bridgeHost: string;
  onBridgeHostChange: (value: string) => void;
  bridgeHostError?: string;
  bridgeHostInputRef?: Ref<HTMLInputElement>;
  bridgePort: number;
  onBridgePortChange: (value: number) => void;
  authToken: string;
  onAuthTokenChange: (value: string) => void;
}

export function ConnectionSectionFields({
  bridgeHost,
  onBridgeHostChange,
  bridgeHostError,
  bridgeHostInputRef,
  bridgePort,
  onBridgePortChange,
  authToken,
  onAuthTokenChange,
}: ConnectionSectionFieldsProps) {
  const [showAuthToken, setShowAuthToken] = useState(false);
  return (
    <ConnectionSection title="连接" description="桥接地址、Tailscale IP 与 daemon 认证令牌。">
      <div>
        <FieldLabel>桥接地址 / Tailscale IP *</FieldLabel>
        <AmbientInput
          ref={bridgeHostInputRef}
          value={bridgeHost}
          aria-invalid={bridgeHostError ? 'true' : undefined}
          onChange={(event) => onBridgeHostChange(event.target.value)}
          placeholder="100.127.23.27[:40807] 或 macstudio.tailnet"
          style={inputStyle(bridgeHostError ? { borderColor: 'var(--zterm-settings-danger, #b4233a)' } : undefined)}
        />
        {bridgeHostError ? (
          <div role="alert" style={{ marginTop: '6px', fontSize: '12px', color: 'var(--zterm-settings-danger, #b4233a)' }}>
            {bridgeHostError}
          </div>
        ) : null}
      </div>

      <div>
        <FieldLabel>桥接端口</FieldLabel>
        <AmbientInput
          type="number"
          value={bridgePort}
          onChange={(event) => onBridgePortChange(Number.parseInt(event.target.value, 10) || DEFAULT_BRIDGE_PORT)}
          style={inputStyle()}
        />
      </div>

      <div>
        <FieldLabel>桥接认证令牌</FieldLabel>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <AmbientInput
            type={showAuthToken ? 'text' : 'password'}
            autoComplete="off"
            value={authToken}
            onChange={(event) => onAuthTokenChange(event.target.value)}
            placeholder="daemon 的共享 token"
            style={inputStyle({ flex: 1, minWidth: 0 })}
          />
          <AmbientButton
            type="button"
            variant="outline"
            aria-label={showAuthToken ? '隐藏令牌' : '显示令牌'}
            aria-pressed={showAuthToken}
            onClick={() => setShowAuthToken((prev) => !prev)}
            style={{ minHeight: '48px', minWidth: '64px', padding: '0 12px', flexShrink: 0, fontSize: '13px', fontWeight: 700 }}
          >
            {showAuthToken ? '隐藏' : '显示'}
          </AmbientButton>
        </div>
      </div>
    </ConnectionSection>
  );
}
