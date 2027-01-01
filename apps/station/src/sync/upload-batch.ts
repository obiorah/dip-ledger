import { ApiError, serverUnreachable } from '../api';

// DEV-07: how many queued changes go in one upload. An upload has 20 seconds like every other call,
// so on a slow network a full batch might never finish. Each failure to reach the server halves the
// next batch, down to one change, and each success doubles it back up to the full size.

export const FULL_BATCH = 100;

export class UploadBatch {
  size = FULL_BATCH;

  succeeded() {
    this.size = Math.min(FULL_BATCH, this.size * 2);
  }

  failed(error: unknown) {
    // DEV-05: a 413 says the changes are too many for one upload, so fewer go next; or they would never go.
    const tooLarge = error instanceof ApiError && error.status === 413;
    if (tooLarge || serverUnreachable(error)) this.size = Math.max(1, Math.floor(this.size / 2));
  }
}
