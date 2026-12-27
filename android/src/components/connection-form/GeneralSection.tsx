import type { Ref } from 'react';
import { ConnectionSection, FieldLabel, TagList, inputStyle } from './ConnectionSection';
import { AmbientButton, AmbientInput } from '../ambient';

interface GeneralSectionProps {
  name: string;
  onNameChange: (value: string) => void;
  nameError?: string;
  nameInputRef?: Ref<HTMLInputElement>;
  tagInput: string;
  onTagInputChange: (value: string) => void;
  onAddTag: () => void;
  tags: string[];
  onRemoveTag: (tag: string) => void;
}

export function GeneralSection({
  name,
  onNameChange,
  nameError,
  nameInputRef,
  tagInput,
  onTagInputChange,
  onAddTag,
  tags,
  onRemoveTag,
}: GeneralSectionProps) {
  return (
    <ConnectionSection title="常规" description="连接的基本标识与分组标签。">
      <div>
        <FieldLabel>名称 *</FieldLabel>
        <AmbientInput
          ref={nameInputRef}
          value={name}
          aria-invalid={nameError ? 'true' : undefined}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="例如：MacStudio"
          style={inputStyle(nameError ? { borderColor: 'var(--zterm-settings-danger, #b4233a)' } : undefined)}
        />
        {nameError ? (
          <div role="alert" style={{ marginTop: '6px', fontSize: '12px', color: 'var(--zterm-settings-danger, #b4233a)' }}>
            {nameError}
          </div>
        ) : null}
      </div>

      <div>
        <FieldLabel>标签</FieldLabel>
        <div style={{ display: 'flex', gap: '10px' }}>
          <AmbientInput
            value={tagInput}
            onChange={(event) => onTagInputChange(event.target.value)}
            placeholder="例如：home-lab"
            style={inputStyle({ flex: 1, minWidth: 0 })}
          />
          <AmbientButton type="button" onClick={onAddTag} style={{ ...inputStyle({ width: '84px', flexShrink: 0 }), fontWeight: 700, cursor: 'pointer' }}>
            添加
          </AmbientButton>
        </div>
        <div style={{ marginTop: '12px' }}>
          <TagList tags={tags} onRemove={onRemoveTag} />
        </div>
      </div>
    </ConnectionSection>
  );
}
