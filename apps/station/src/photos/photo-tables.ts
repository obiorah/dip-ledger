import { column, Table } from '@powersync/react-native';

/**
 * NFR-22, SHF-01, SHF-13: photos taken on this device, waiting to be sent. Local only: a photo is never
 * in the record's own upload, so a photo can never hold a save back. It goes once its record is on the
 * server, and leaves this table once the server keeps it. One it refuses stays, with the reason, until
 * someone dismisses it.
 */
const photo_queue = new Table(
  {
    doc_type: column.text,
    /** The record the photo is of: the shift (meter photo) or the terminal total. */
    entity_id: column.text,
    nozzle_id: column.text,
    /** The JPEG, base64. */
    content: column.text,
    size_bytes: column.integer,
    created_by: column.text,
    created_at: column.text,
    /** Why the server did not keep it; null while it waits. */
    problem: column.text,
  },
  { localOnly: true },
);

export const PHOTO_TABLES = { photo_queue };
