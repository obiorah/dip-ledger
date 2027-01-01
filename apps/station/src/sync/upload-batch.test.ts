import { ApiError, NetworkError } from '../api';
import { UploadBatch } from './upload-batch';

describe('DEV-07 uploading after days offline on a slow network', () => {
  it('DEV-07 halves the batch each time the server is not reached, and grows it back', () => {
    const batch = new UploadBatch();
    expect(batch.size).toBe(100);
    batch.failed(new NetworkError());
    batch.failed(new NetworkError());
    expect(batch.size).toBe(25);
    for (let i = 0; i < 10; i++) batch.failed(new NetworkError());
    expect(batch.size).toBe(1);
    for (let i = 0; i < 10; i++) batch.succeeded();
    expect(batch.size).toBe(100);
  });

  it('DEV-05 sends fewer changes when the server says an upload is too large', () => {
    const batch = new UploadBatch();
    batch.failed(new ApiError(413, null, 'request entity too large'));
    expect(batch.size).toBe(50);
  });

  it("DEV-07 keeps the size when the server answered, as it is not the network's fault", () => {
    const batch = new UploadBatch();
    batch.failed(new ApiError(401, null, 'session ended'));
    expect(batch.size).toBe(100);
  });
});
