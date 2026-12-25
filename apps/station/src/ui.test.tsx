import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { color, contrastRatio, touchTarget } from '@dip-ledger/ui';
import { FACES } from './type';
import { expectTouchTargets } from './testing/touch';
import {
  BackButton,
  Button,
  Chip,
  Choices,
  colors,
  Difference,
  Field,
  FigureRow,
  Line,
  MESSAGE_MS,
  MessageHost,
  Notice,
  pressBack,
  Screen,
  showMessage,
  Steps,
  Switch,
  type ButtonVariant,
} from './ui';

/** The drawn marks of a shape: a screen reader skips them, as the words say it. */
const marks = (shape: string) =>
  screen.queryAllByTestId(`mark ${shape}`, { includeHiddenElements: true });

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

describe('NFR-16 the header and the fixed footer', () => {
  it('NFR-16 the header arrow is a 48 dp Back that the Back key runs, and does nothing while saving', async () => {
    const back = jest.fn();
    const view = await render(
      <Screen title="Close shift" subtitle="Musa Ibrahim" onBack={back} backDisabled>
        <Text>Body</Text>
      </Screen>,
    );
    const arrow = screen.getByRole('button', { name: 'Back' });
    expect(flat<ViewStyle>(arrow.props.style).width).toBe(touchTarget.stationMinDp);
    expect(flat<ViewStyle>(arrow.props.style).height).toBe(touchTarget.stationMinDp);
    expect(arrow).toBeDisabled();
    expect(pressBack()).toBe(false);
    await view.rerender(
      <Screen title="Close shift" subtitle="Musa Ibrahim" onBack={back}>
        <Text>Body</Text>
      </Screen>,
    );
    expect(pressBack()).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(back).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('header', { name: 'Close shift' })).toBeTruthy();
    expect(screen.getByText('Musa Ibrahim')).toBeTruthy();
  });

  it('NFR-16 the main button stays below the scrolling part, so the last item scrolls clear of it', async () => {
    await render(
      <Screen scroll title="Record a sale" footer={<Button title="Save sale" onPress={() => {}} />}>
        <Text>Last item</Text>
      </Screen>,
    );
    const save = screen.getByRole('button', { name: 'Save sale' });
    const inScroll = (node: typeof save | null): boolean =>
      node
        ? String(node.type).includes('ScrollView') || inScroll(node.parent as typeof save | null)
        : false;
    expect(inScroll(screen.getByText('Last item'))).toBe(true);
    expect(inScroll(save)).toBe(false);
  });
});

describe('NFR-16 NFR-25 the shared parts', () => {
  it('BR-SHF-07 NFR-16 a difference has its drawn mark, words and colour, never colour alone', async () => {
    await render(
      <>
        <Difference varianceKobo={-500000n} />
        <Difference varianceKobo={25000n} />
        <Difference varianceKobo={0n} />
        <Difference varianceKobo={null} />
      </>,
    );
    const colour = (words: string) => flat<TextStyle>(screen.getByText(words).props.style).color;
    expect(colour('Short by ₦5,000.00.')).toBe(color['status-short']);
    expect(colour('Over by ₦250.00.')).toBe(color['status-over']);
    expect(colour('No difference.')).toBe(color['status-balanced']);
    expect(colour('Not counted yet')).toBe(color.slate);
    expect(marks('▼')).toHaveLength(1);
    expect(marks('▲')).toHaveLength(1);
    expect(marks('✓')).toHaveLength(1);
    // Drawn, not typed: no font has to have the marks.
    expect(screen.queryByText(/[▼▲✓●]/)).toBeNull();
  });

  it('NFR-25 chips: Open with a dot on ink tint, Waiting on amber tint, Closed with a tick on green tint', async () => {
    await render(
      <>
        <Chip tone="open">Open</Chip>
        <Chip tone="wait">Waiting for you</Chip>
        <Chip tone="closed">Closed</Chip>
      </>,
    );
    const box = (name: string) => flat<ViewStyle>(screen.getByLabelText(name).props.style);
    const text = (name: string) => flat<TextStyle>(screen.getByText(name).props.style);
    expect(box('Open').backgroundColor).toBe(color['ink-tint']);
    expect(box('Waiting for you').backgroundColor).toBe(color['amber-tint']);
    expect(text('Waiting for you').color).toBe(color['amber-text']);
    expect(box('Closed').backgroundColor).toBe(color['balanced-tint']);
    expect(text('Closed').color).toBe(color['status-balanced']);
    expect(marks('●')).toHaveLength(1);
    expect(marks('✓')).toHaveLength(1);
    for (const name of ['Open', 'Waiting for you', 'Closed'])
      expect(
        contrastRatio(String(text(name).color ?? color.ink), String(box(name).backgroundColor)),
      ).toBeGreaterThanOrEqual(4.5);
  });

  it('NFR-16 a line of figures sits over a soft rule, and the sum over an ink one, in IBM Plex Mono', async () => {
    await render(
      <>
        <Line label="Sales by the meters" value="₦94,000.00" />
        <Line label="Expected cash" value="₦85,650.00" sum />
      </>,
    );
    const rule = (text: string) =>
      flat<ViewStyle>(screen.getByText(text).parent?.parent?.props.style);
    expect(rule('Sales by the meters')).toMatchObject({
      borderTopWidth: 1,
      borderTopColor: color['line-soft'],
    });
    expect(rule('Expected cash')).toMatchObject({ borderTopWidth: 2, borderTopColor: color.ink });
    expect(flat<TextStyle>(screen.getByText('₦85,650.00').props.style).fontFamily).toBe(
      FACES.figures600,
    );
  });

  it('NFR-16 a switch has 48 dp parts, and says which is on', async () => {
    const onChange = jest.fn();
    await render(
      <Switch
        label="Enter by"
        options={[
          { value: 'naira', title: 'Naira' },
          { value: 'litres', title: 'Litres' },
        ]}
        value="naira"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Naira' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Litres' })).not.toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'Litres' }));
    expect(onChange).toHaveBeenCalledWith('litres');
    expectTouchTargets();
  });

  it('NFR-16 a picked choice is ink with a drawn tick, an open one has a strong outline, 64 dp', async () => {
    await render(
      <Choices
        label="Nozzle"
        options={[
          { value: 'a', title: 'Pump 1A', hint: 'PMS' },
          { value: 'b', title: 'Pump 1B', hint: 'AGO' },
        ]}
        value="a"
        onChange={() => {}}
      />,
    );
    const box = (name: string) => flat<ViewStyle>(screen.getByRole('radio', { name }).props.style);
    expect(box('Pump 1A').backgroundColor).toBe(color.ink);
    expect(box('Pump 1B').borderColor).toBe(color['line-strong']);
    expect(box('Pump 1B').minHeight).toBe(64);
    expect(marks('✓')).toHaveLength(1);
    expect(screen.queryByText(/✓/)).toBeNull();
  });

  it('NFR-16 a message shows for 4 seconds at the top and is read out', async () => {
    jest.useFakeTimers();
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    try {
      await render(<MessageHost />);
      await act(() => showMessage('Sale saved'));
      expect(screen.getByText('Sale saved')).toBeTruthy();
      expect(announce).toHaveBeenCalledWith('Sale saved');
      await act(() => jest.advanceTimersByTime(MESSAGE_MS - 1));
      expect(screen.getByText('Sale saved')).toBeTruthy();
      await act(() => jest.advanceTimersByTime(1));
      expect(screen.queryByText('Sale saved')).toBeNull();
    } finally {
      announce.mockRestore();
      jest.useRealTimers();
    }
  });

  it('NFR-16 notices and steps: a warning has an amber edge, done is green with a tick, steps say where you are', async () => {
    await render(
      <>
        <Notice>
          <Text>Enter the meters now</Text>
        </Notice>
        <Notice tone="ok">
          <Text>Saved</Text>
        </Notice>
        <Steps count={3} at={1} />
      </>,
    );
    expect(screen.getByLabelText('Step 2 of 3')).toBeTruthy();
    expect(marks('✓')).toHaveLength(1);
  });

  it('NFR-16 the walk catches a control or a field under 48 dp', async () => {
    await render(
      <>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Tiny"
          style={{ height: 30 }}
          onPress={() => {}}
        />
        <TextInput
          accessibilityLabel="Small field"
          style={{ height: 20 }}
          onChangeText={() => {}}
        />
      </>,
    );
    expect(() => expectTouchTargets()).toThrow('Tiny (30 dp), Small field (20 dp)');
  });
});
