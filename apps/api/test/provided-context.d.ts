// Values global-setup.ts hands to the test workers through provide/inject.
import 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabase: {
      adminUrl: string;
      ownerUrl: string;
      appUrl: string;
      consoleUrl: string;
      keysUrl: string;
      eraserUrl: string;
    };
  }
}
