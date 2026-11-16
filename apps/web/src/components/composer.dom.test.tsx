// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_CHIPS } from '../lib/thread';
import type { ComposerChips } from '../lib/thread';
import type { UploadChip } from '../lib/uploads';
import { Composer } from './Composer';
import { LanguageProvider } from './ui';

// The composer (UX3 Step 2) in jsdom with the English strings: the disabled rule for both actions, the format and
// music chips, and the attachment chips with their remove buttons.

afterEach(() => {
  cleanup();
});

const recording: UploadChip = {
  id: 'recording-1',
  kind: 'recording',
  name: 'demo.mp4',
  bytes: 2048,
  durationMs: 12_300,
};

function mount(
  overrides: Partial<{
    text: string;
    attachments: UploadChip[];
    chips: ComposerChips;
    website: string;
    busy: boolean;
  }> = {},
) {
  const onCreate = vi.fn();
  const onFindAngles = vi.fn();
  const onChips = vi.fn<(next: ComposerChips) => void>();
  const onRemove = vi.fn<(id: string) => void>();
  render(
    <LanguageProvider>
      <Composer
        text={overrides.text ?? ''}
        onText={() => undefined}
        attachments={overrides.attachments ?? []}
        onAttach={() => undefined}
        onRemove={onRemove}
        chips={overrides.chips ?? DEFAULT_CHIPS}
        onChips={onChips}
        website={overrides.website ?? ''}
        busy={overrides.busy ?? false}
        onCreate={onCreate}
        onFindAngles={onFindAngles}
      />
    </LanguageProvider>,
  );
  return { onCreate, onFindAngles, onChips, onRemove };
}

const createButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /Create kit/ });
const anglesButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Find angles' });

describe('Composer', () => {
  it('disables both actions with one reason until there is text, a recording or a website', () => {
    mount();
    expect(createButton().disabled).toBe(true);
    expect(anglesButton().disabled).toBe(true);
    expect(
      screen.getByText(/Write what you shipped, attach a recording, or add your website/),
    ).toBeTruthy();
    expect(screen.getByText('Results are much better with a recording.')).toBeTruthy();
    cleanup();

    const typed = mount({ text: 'We shipped dark mode.' });
    expect(createButton().disabled).toBe(false);
    expect(anglesButton().disabled).toBe(false);
    expect(screen.getByText(/remembered for this thread/)).toBeTruthy();
    fireEvent.click(createButton());
    fireEvent.click(anglesButton());
    expect(typed.onCreate).toHaveBeenCalledTimes(1);
    expect(typed.onFindAngles).toHaveBeenCalledTimes(1);
    cleanup();

    mount({ attachments: [recording] });
    expect(createButton().disabled).toBe(false);
    expect(screen.queryByText('Results are much better with a recording.')).toBeNull();
    cleanup();

    mount({ website: 'vela.an-tho.com' });
    expect(createButton().disabled).toBe(false);
    cleanup();

    mount({ text: 'Something', busy: true });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Working/ }).disabled).toBe(true);
  });

  it('pre-selects 16:9, Carousel and Upbeat, and toggles the chips', () => {
    const { onChips } = mount();
    const pressed = screen
      .getAllByRole('button', { pressed: true })
      .map((button) => button.textContent);
    expect(pressed).toEqual(['16:9', 'Carousel PDF']);
    expect(screen.getByRole('radio', { checked: true }).textContent).toBe('Upbeat');
    fireEvent.click(screen.getByRole('button', { name: '9:16' }));
    expect(onChips).toHaveBeenLastCalledWith({ ...DEFAULT_CHIPS, videoRatios: ['16:9', '9:16'] });
    fireEvent.click(screen.getByRole('button', { name: '16:9' }));
    expect(onChips).toHaveBeenLastCalledWith({ ...DEFAULT_CHIPS, videoRatios: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Carousel PDF' }));
    expect(onChips).toHaveBeenLastCalledWith({ ...DEFAULT_CHIPS, carousel: false });
    fireEvent.click(screen.getByRole('radio', { name: 'Calm' }));
    expect(onChips).toHaveBeenLastCalledWith({ ...DEFAULT_CHIPS, music: 'calm' });
    fireEvent.click(screen.getByRole('radio', { name: 'None' }));
    expect(onChips).toHaveBeenLastCalledWith({ ...DEFAULT_CHIPS, music: 'none' });
  });

  it('shows attachment chips with duration or size and a remove button', () => {
    const { onRemove } = mount({
      attachments: [recording, { id: 'logo-1', kind: 'logo', name: 'logo.png', bytes: 3072 }],
    });
    expect(screen.getByText(/demo\.mp4 · 12\.3 s/)).toBeTruthy();
    expect(screen.getByText(/logo\.png · 3 KB/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove demo.mp4' }));
    expect(onRemove).toHaveBeenCalledWith('recording-1');
    // The hidden file inputs exist for each button.
    expect(screen.getByLabelText('Recording')).toHaveProperty('type', 'file');
    expect(screen.getByLabelText('Screenshots')).toHaveProperty('multiple', true);
    expect(screen.getByLabelText('Logo')).toHaveProperty('accept', '.png,.svg');
  });
});
