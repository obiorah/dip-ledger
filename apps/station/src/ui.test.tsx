import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type TextStyle, type ViewStyle } from 'react-native';
import { color, contrastRatio, touchTarget } from '@dip-ledger/ui';
import { FACES } from './type';
import { BackButton, Button, colors, Field, FigureRow, pressBack, type ButtonVariant } from './ui';

/** A style as one object: `flatten` may give undefined for an empty style. */
const flat = <T,>(style: unknown) => (StyleSheet.flatten(style as never) ?? {}) as T;

async function button(variant: ButtonVariant, disabled = false) {
  await render(
    <Button title="Go" variant={variant} disabled={disabled} onPress={() => undefined} />,
  );
  const box = flat<ViewStyle>(screen.getByRole('button').props.style);
  const text = flat<TextStyle>(screen.getByText('Go').props.style);
  return { box, text };
}

describe('NFR-16 station theme', () => {
  it('NFR-16 takes every colour from the brand tokens', () => {
    const tokens = new Set<string>(Object.values(color));
    for (const value of Object.values(colors)) expect(tokens).toContain(value);
  });

  it('NFR-16 the primary button is amber with ink text, 56 dp tall, readable in sun', async () => {
    const { box, text } = await button('primary');
    expect(box.backgroundColor).toBe(color.amber);
    expect(text.color).toBe(color.ink);
    expect(box.minHeight).toBe(touchTarget.stationPrimaryDp);
    expect(contrastRatio(String(text.color), String(box.backgroundColor))).toBeGreaterThan(7);
  });

  it('NFR-16 the secondary button is white with a 2 dp ink outline, 48 dp or more', async () => {
    const { box, text } = await button('secondary');
    expect(box.backgroundColor).toBe(color.surface);
    expect(box.borderWidth).toBe(2);
    expect(box.borderColor).toBe(color.ink);
    expect(text.color).toBe(color.ink);
    expect(box.minHeight).toBeGreaterThanOrEqual(touchTarget.stationMinDp);
  });

  it('NFR-16 the destructive button is status-over with white text and a word', async () => {
    const { box, text } = await button('destructive');
    expect(box.backgroundColor).toBe(color['status-over']);
    expect(text.color).toBe(color.surface);
    expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy();
    expect(contrastRatio(String(text.color), String(box.backgroundColor))).toBeGreaterThan(4.5);
  });

  it.each(['primary', 'secondary', 'destructive'] as const)(
    'NFR-16 a disabled %s button is line with slate text, at 4.5:1 or more, and says it is disabled',
    async (variant) => {
      const { box, text } = await button(variant, true);
      expect(box.backgroundColor).toBe(color.line);
      expect(text.color).toBe(color.slate);
      expect(contrastRatio(String(text.color), String(box.backgroundColor))).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(screen.getByRole('button')).toBeDisabled();
    },
  );

  it('NFR-16 the text button is still a 48 dp target', async () => {
    const { box, text } = await button('text');
    expect(box.minHeight).toBeGreaterThanOrEqual(touchTarget.stationMinDp);
    expect(text.color).toBe(color.ink);
  });

  it('NFR-16 amber is never text on white', () => {
    expect(contrastRatio(color.amber, color.surface)).toBeLessThan(4.5);
    expect(Object.entries(colors).find(([, value]) => value === color.amber)?.[0]).toBe('amber');
    expect(contrastRatio(colors.amberText, colors.white)).toBeGreaterThanOrEqual(4.5);
  });

  it('NFR-16 money, litres and meter readings are typed and shown in IBM Plex Mono, right-aligned', async () => {
    await render(
      <>
        <Field label="Closing meter" keyboardType="decimal-pad" value="1" />
        <Field label="Note" value="n" />
        <FigureRow label="Expected cash" value="₦85,650.00" />
      </>,
    );
    const font = (label: string) =>
      flat<TextStyle>(screen.getByLabelText(label).props.style).fontFamily;
    expect(font('Closing meter')).toBe(FACES.figures500);
    expect(font('Note')).toBe(FACES.body400);
    const figure = flat<TextStyle>(screen.getByText('₦85,650.00').props.style);
    expect(figure.fontFamily).toBe(FACES.figures500);
    expect(figure.textAlign).toBe('right');
  });
});

describe('NFR-16 the Android Back key', () => {
  it('NFR-16 the Back key does what the Back button on the screen does', async () => {
    const back = jest.fn();
    await render(<BackButton title="Back" onPress={back} />);
    expect(pressBack()).toBe(true);
    expect(back).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(back).toHaveBeenCalledTimes(2);
  });

  it('NFR-16 the Back key does nothing while Back is disabled, or once the screen has gone', async () => {
    const back = jest.fn();
    const view = await render(<BackButton title="Back" onPress={back} disabled />);
    expect(pressBack()).toBe(false);
    await view.rerender(<BackButton title="Back" onPress={back} />);
    expect(pressBack()).toBe(true);
    await view.unmount();
    expect(pressBack()).toBe(false);
    expect(back).toHaveBeenCalledTimes(1);
  });
});
