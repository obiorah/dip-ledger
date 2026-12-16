import { render, screen } from '@testing-library/react-native';
import App from './App';

it('says hello', async () => {
  await render(<App />);
  expect(screen.getByText('Hello from Dip Ledger station')).toBeTruthy();
});
