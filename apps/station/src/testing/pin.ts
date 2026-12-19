import { fireEvent, screen } from '@testing-library/react-native';

/** Types a PIN on the on-screen pad (PLT-05): pick the PIN by its label, then press the digits. */
export async function enterPin(label: string, pin: string) {
  await fireEvent.press(screen.getByRole('button', { name: label }));
  for (const digit of pin) await fireEvent.press(screen.getByRole('button', { name: digit }));
}
