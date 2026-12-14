import base from '@dip-ledger/config/eslint';
import nextVitals from 'eslint-config-next/core-web-vitals';

const config = [...nextVitals, ...base];

export default config;
