import { StreamableFile } from '@nestjs/common';
import { StreamableFileOptions } from '@nestjs/common/file-stream/interfaces';
import { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

export function createStreamableFile(
  stream: Readable,
  response: ServerResponse,
  options?: StreamableFileOptions,
): StreamableFile {
  const file = new StreamableFile(stream, options);
  const destroyStream = () => {
    stream.destroy();
  };

  if (response.destroyed) {
    destroyStream();
  } else if (!stream.destroyed) {
    // Piping alone leaves the upstream stream paused when the client disconnects.
    response.once('close', destroyStream);
    stream.once('close', () => response.off('close', destroyStream));
  }

  return file;
}
