import { screen } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';
import { touchTarget } from '@dip-ledger/ui';

/** What a screen reader calls a control, and so what a thumb has to hit. */
const CONTROLS = ['button', 'radio', 'checkbox', 'switch', 'link', 'tab', 'adjustable'] as const;

/** Every control the screens took a style for, by test name, so a walk can say how many it saw. */
export const touched = new Set<string>();

type Host = { props: Record<string, unknown>; type: unknown };

export function tallness(element: Host): number {
  const style = (StyleSheet.flatten(element.props.style as never) ?? {}) as ViewStyle;
  const values = [style.minHeight, style.height].filter(
    (value): value is number => typeof value === 'number',
  );
  return values.length ? Math.max(...values) : 0;
}

function nameOf(element: Host): string {
  const label = element.props.accessibilityLabel;
  if (typeof label === 'string') return label;
  const placeholder = element.props.placeholder;
  return typeof placeholder === 'string' ? placeholder : String(element.props.testID ?? '?');
}

/**
 * NFR-16: every control on the screen now is 48 dp or more, and so is every field. Called before each
 * press in the screen tests, so it walks every screen they reach.
 */
export function expectTouchTargets() {
  const small: string[] = [];
  const controls = CONTROLS.flatMap((role) => screen.queryAllByRole(role)) as unknown as Host[];
  const fields = (screen.container?.queryAll(
    (node) => node.type === 'TextInput' && typeof node.props.onChangeText === 'function',
  ) ?? []) as unknown as Host[];
  for (const element of [...controls, ...fields]) {
    touched.add(nameOf(element));
    if (tallness(element) < touchTarget.stationMinDp)
      small.push(`${nameOf(element)} (${tallness(element)} dp)`);
  }
  if (small.length) throw new Error(`NFR-16 controls under 48 dp: ${small.join(', ')}`);
}
