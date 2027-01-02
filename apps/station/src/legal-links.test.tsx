import { Linking } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LegalLinks } from './legal-links';

it('NFR-08 opens the privacy notice and the terms in the browser', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  await render(<LegalLinks apiUrl="https://api.example.com" />);
  for (const [title, document] of [
    ['Privacy notice', 'privacy'],
    ['Terms of use', 'terms'],
    ['Data processing terms', 'processing'],
  ] as const) {
    await fireEvent.press(screen.getByText(title));
    expect(open).toHaveBeenLastCalledWith(`https://api.example.com/legal/${document}`);
  }
});
