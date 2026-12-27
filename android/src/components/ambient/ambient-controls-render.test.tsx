// @vitest-environment jsdom

import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  AmbientButton,
  AmbientInput,
  AmbientSelect,
  AmbientTextarea,
} from '.';

describe('ambient shared controls render owner DOM', () => {
  it('renders AmbientButton as a button with ambient classes', () => {
    const { container } = render(<AmbientButton aria-label="ambient button">保存</AmbientButton>);
    const button = container.querySelector('button');
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-label')).toBe('ambient button');
    expect(button?.className).toContain('ambient');
    expect(button?.className).toContain('ambient-control');
    expect(button?.className).toContain('amb-button');
    expect(button?.className).toContain('amb-chamfer');
  });

  it('lets explicit caller geometry win over variant minimums', () => {
    const { container } = render(
      <>
        <AmbientButton aria-label="checkbox" style={{ width: '18px', height: '18px' }} />
        <AmbientButton aria-label="icon" style={{ width: '34px', height: '34px' }} />
        <AmbientButton aria-label="default" />
      </>,
    );
    const [checkbox, icon, defaultButton] = Array.from(container.querySelectorAll('button'));
    for (const button of [checkbox, icon]) {
      expect(button.style.minWidth).toBe('0px');
      expect(button.style.minHeight).toBe('0px');
    }
    expect(defaultButton.style.minWidth).toBe('44px');
  });

  it('marks transparent button variants as flat so material hover states do not fill them', () => {
    const { container } = render(
      <>
        <AmbientButton aria-label="saved open" variant="saved-open" />
        <AmbientButton aria-label="transparent" style={{ background: 'transparent' }} />
        <AmbientButton aria-label="material" />
      </>,
    );
    const [savedOpen, transparent, material] = Array.from(container.querySelectorAll('button'));
    expect(savedOpen.getAttribute('data-amb-flat')).toBe('true');
    expect(transparent.getAttribute('data-amb-flat')).toBe('true');
    expect(material.hasAttribute('data-amb-flat')).toBe(false);
  });

  it('tracks pointer press through the shared material state', () => {
    const { container } = render(<AmbientButton aria-label="pressable">Press</AmbientButton>);
    const button = container.querySelector('button');
    expect(button?.getAttribute('data-amb-pressed')).toBeNull();
    fireEvent.pointerDown(button!);
    expect(button?.getAttribute('data-amb-pressed')).toBe('true');
    fireEvent.pointerUp(button!);
    expect(button?.getAttribute('data-amb-pressed')).toBeNull();

    fireEvent.pointerDown(button!);
    expect(button?.getAttribute('data-amb-pressed')).toBe('true');
    fireEvent.pointerCancel(button!);
    expect(button?.getAttribute('data-amb-pressed')).toBeNull();
  });

  it('clears press material when pointer capture is lost outside the button', () => {
    const { container } = render(<AmbientButton aria-label="captured press">Press</AmbientButton>);
    const button = container.querySelector('button')!;
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    const hasPointerCapture = vi.fn(() => true);
    Object.defineProperty(button, 'setPointerCapture', { configurable: true, value: setPointerCapture });
    Object.defineProperty(button, 'releasePointerCapture', { configurable: true, value: releasePointerCapture });
    Object.defineProperty(button, 'hasPointerCapture', { configurable: true, value: hasPointerCapture });

    fireEvent.pointerDown(button, { pointerId: 7 });
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(button.getAttribute('data-amb-pressed')).toBe('true');

    fireEvent.lostPointerCapture(button, { pointerId: 7 });
    expect(button.getAttribute('data-amb-pressed')).toBeNull();
  });

  it('keeps disabled controls on the disabled cursor and material state', () => {
    const { container } = render(<AmbientButton aria-label="disabled" disabled>Disabled</AmbientButton>);
    const button = container.querySelector('button');
    expect(button?.disabled).toBe(true);
    expect(button?.style.cursor).toBe('not-allowed');
  });

  it('keeps flat buttons out of the shared press material', () => {
    const { container } = render(
      <AmbientButton aria-label="flat" style={{ background: 'transparent' }}>Flat</AmbientButton>,
    );
    const button = container.querySelector('button');
    fireEvent.pointerDown(button!);
    expect(button?.getAttribute('data-amb-pressed')).toBeNull();
  });

  it('renders AmbientInput as an input with ambient classes', () => {
    const { container } = render(<AmbientInput aria-label="ambient input" />);
    const input = container.querySelector('input');
    expect(input).not.toBeNull();
    expect(input?.getAttribute('aria-label')).toBe('ambient input');
    expect(input?.className).toContain('ambient');
    expect(input?.className).toContain('ambient-control');
    expect(input?.className).toContain('amb-chamfer');
  });

  it('keeps checkbox geometry fixed instead of stretching to the field width', () => {
    const { container } = render(
      <>
        <AmbientInput aria-label="checkbox" type="checkbox" />
        <AmbientInput aria-label="text field" />
      </>,
    );
    const [checkbox, textField] = Array.from(container.querySelectorAll('input'));
    expect(checkbox.style.width).toBe('18px');
    expect(checkbox.style.height).toBe('18px');
    expect(checkbox.style.minWidth).toBe('18px');
    expect(checkbox.style.minHeight).toBe('18px');
    expect(checkbox.style.padding).toBe('0px');
    expect(checkbox.style.margin).toBe('0px');
    expect(checkbox.style.flex).toBe('0 0 18px');
    expect(textField.style.width).toBe('100%');
    expect(textField.style.minHeight).toBe('44px');
  });

  it('keeps caller geometry while the shared field material owns visual properties', () => {
    const { container } = render(
      <>
        <AmbientInput
          aria-label="input"
          style={{
            width: '72%',
            background: 'rgb(1, 2, 3)',
            border: '1px solid red',
            borderColor: 'red',
            borderWidth: '3px',
            borderStyle: 'dashed',
            color: 'red',
            boxShadow: 'none',
            textShadow: 'none',
          }}
        />
        <AmbientSelect
          aria-label="select"
          style={{
            minHeight: '38px',
            background: 'rgb(1, 2, 3)',
            border: '1px solid red',
            borderColor: 'red',
            borderWidth: '3px',
            borderStyle: 'dashed',
            color: 'red',
            boxShadow: 'none',
            textShadow: 'none',
          }}
        >
          <option>a</option>
        </AmbientSelect>
        <AmbientTextarea
          aria-label="textarea"
          style={{
            minHeight: '76px',
            background: 'rgb(1, 2, 3)',
            border: '1px solid red',
            borderColor: 'red',
            borderWidth: '3px',
            borderStyle: 'dashed',
            color: 'red',
            boxShadow: 'none',
            textShadow: 'none',
          }}
        />
      </>,
    );

    const input = container.querySelector('input');
    const select = container.querySelector('select');
    const textarea = container.querySelector('textarea');
    expect(input?.style.width).toBe('72%');
    expect(select?.style.minHeight).toBe('38px');
    expect(textarea?.style.minHeight).toBe('76px');
    for (const control of [input, select, textarea]) {
      expect(control?.style.border).toContain('var(--zterm-settings-border)');
      expect(control?.style.backgroundColor).toBe('var(--zterm-settings-field)');
      expect(control?.style.color).toBe('var(--zterm-settings-text)');
      expect(control?.style.borderRadius).toBe('8px');
      expect(control?.style.boxShadow).toBe('');
      expect(control?.style.textShadow).toBe('');
    }
  });

  it('keeps accent buttons on the flat primary fill with its paired text color', () => {
    const { container } = render(
      <>
        <AmbientButton aria-label="accent" variant="accent">Accent</AmbientButton>
        <AmbientButton aria-label="settings save" variant="settings-save">Save</AmbientButton>
        <AmbientButton aria-label="compact accent" variant="compact-accent">Compact</AmbientButton>
      </>,
    );

    for (const button of Array.from(container.querySelectorAll('button'))) {
      expect(button.style.backgroundColor).toBe('var(--zterm-settings-accent)');
      expect(button.style.color).toBe('var(--zterm-settings-accent-text)');
      expect(button.style.border).toContain('1px solid var(--zterm-settings-accent)');
      expect(button.style.boxShadow).toBe('');
      expect(button.style.textShadow).toBe('');
    }
  });

  it('renders AmbientSelect as a select with ambient classes', () => {
    const { container } = render(<AmbientSelect aria-label="ambient select"><option>a</option></AmbientSelect>);
    const select = container.querySelector('select');
    expect(select).not.toBeNull();
    expect(select?.getAttribute('aria-label')).toBe('ambient select');
    expect(select?.className).toContain('ambient');
    expect(select?.className).toContain('ambient-control');
    expect(select?.className).toContain('amb-select');
    expect(select?.className).toContain('amb-chamfer');
  });

  it('renders AmbientTextarea as a textarea with ambient classes', () => {
    const { container } = render(<AmbientTextarea aria-label="ambient textarea" />);
    const textarea = container.querySelector('textarea');
    expect(textarea).not.toBeNull();
    expect(textarea?.getAttribute('aria-label')).toBe('ambient textarea');
    expect(textarea?.className).toContain('ambient');
    expect(textarea?.className).toContain('ambient-control');
    expect(textarea?.className).toContain('amb-chamfer');
  });
});
