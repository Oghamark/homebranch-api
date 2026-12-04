import { PassThrough, Readable } from 'stream';
import { EventEmitter } from 'node:events';
import { NotFoundException } from '@nestjs/common';
import { BookPublicationController } from 'src/modules/book/publication/book-publication.controller';
import { BookFormatType } from 'src/modules/book/format/book-format-type.enum';

describe('BookPublicationController', () => {
  const publicationService = {};
  const bookService = {
    getDownload: jest.fn(),
    assertAccess: jest.fn(),
  };
  const storage = {
    getFileStream: jest.fn(),
    getFileStats: jest.fn(),
  };
  const user = { id: 'user-1', email: 'u@x.com', roles: ['USER'] };
  const response = Object.assign(new EventEmitter(), {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    setHeader: jest.fn(),
    end: jest.fn(),
    destroyed: false,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    response.removeAllListeners();
    response.destroyed = false;
    bookService.assertAccess.mockResolvedValue(undefined);
  });

  it('streams guarded downloads from storage', async () => {
    bookService.getDownload.mockResolvedValue({
      book: { title: 'Storage Book' },
      format: BookFormatType.EPUB,
      fileName: 'Storage Book.epub',
    });
    storage.getFileStream.mockResolvedValue({
      stream: Readable.from(Buffer.from('book')),
      mimeType: 'application/epub+zip',
      size: 4,
    });
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await expect(
      controller.downloadBook(user, 'book-1', {}, { headers: {} } as never, response as never),
    ).resolves.toBeDefined();
    expect(storage.getFileStream).toHaveBeenCalledWith('books/Storage Book.epub');
    expect(response.status).not.toHaveBeenCalled();
  });

  it('checks ownership in cloud mode before downloading', async () => {
    process.env.CLOUD_MODE = 'true';
    bookService.assertAccess.mockRejectedValue(new NotFoundException('Book not found'));
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await expect(
      controller.downloadBook(user, 'book-1', {}, { headers: {} } as never, response as never),
    ).rejects.toThrow(NotFoundException);
    expect(bookService.assertAccess).toHaveBeenCalledWith('book-1', 'user-1');
    expect(bookService.getDownload).not.toHaveBeenCalled();
    delete process.env.CLOUD_MODE;
  });

  it('preserves the existing 404 response shape for missing files', async () => {
    bookService.getDownload.mockResolvedValue({
      book: { title: 'Missing Book' },
      format: BookFormatType.EPUB,
      fileName: 'missing.epub',
    });
    storage.getFileStream.mockRejectedValue(new NotFoundException('missing'));
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await controller.downloadBook(user, 'book-1', {}, { headers: {} } as never, response as never);

    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      error: 'BOOK_FILE_NOT_FOUND',
      message: 'Book file not found on server',
    });
  });

  it('streams requested byte ranges for audiobook seeking', async () => {
    bookService.getDownload.mockResolvedValue({
      book: { title: 'Audio Book' },
      format: BookFormatType.MP3,
      fileName: 'Audio Book.mp3',
    });
    storage.getFileStats.mockResolvedValue({ size: 10, mtimeMs: 0 });
    storage.getFileStream.mockResolvedValue({
      stream: Readable.from(Buffer.from('2345')),
      mimeType: 'audio/mpeg',
      size: 10,
      contentRange: 'bytes 2-5/10',
    });
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await expect(
      controller.downloadBook(user, 'book-1', {}, { headers: { range: 'bytes=2-5' } } as never, response as never),
    ).resolves.toBeDefined();

    expect(storage.getFileStream).toHaveBeenCalledWith('books/Audio Book.mp3', { start: 2, end: 5 });
    expect(response.status).toHaveBeenCalledWith(206);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Range', 'bytes 2-5/10');
    expect(response.setHeader).toHaveBeenCalledWith('Content-Length', '4');
  });

  it.each([undefined, 'bytes=2-5'])('destroys abandoned downloads with range %s', async (range) => {
    const stream = new PassThrough();
    bookService.getDownload.mockResolvedValue({
      book: { title: 'Audio Book' },
      format: BookFormatType.MP3,
      fileName: 'audio.mp3',
    });
    storage.getFileStats.mockResolvedValue({ size: 10, mtimeMs: 0 });
    storage.getFileStream.mockResolvedValue({ stream, mimeType: 'audio/mpeg', size: 10 });
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await controller.downloadBook(user, 'book-1', {}, { headers: { range } } as never, response as never);
    response.emit('close');

    expect(stream.destroyed).toBe(true);
  });

  it('destroys a download if the client disconnected while storage was loading', async () => {
    const stream = new PassThrough();
    bookService.getDownload.mockResolvedValue({
      book: { title: 'Storage Book' },
      format: BookFormatType.EPUB,
      fileName: 'book.epub',
    });
    storage.getFileStream.mockImplementation(() => {
      response.destroyed = true;
      return Promise.resolve({ stream, mimeType: 'application/epub+zip', size: 4 });
    });
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await controller.downloadBook(user, 'book-1', {}, { headers: {} } as never, response as never);

    expect(stream.destroyed).toBe(true);
  });

  it('streams the requested indexed MP3 audiobook track', async () => {
    bookService.getDownload.mockResolvedValue({
      book: {
        title: 'Audio Book',
        formats: [
          {
            format: BookFormatType.MP3,
            audioTracks: [
              { fileName: 'Audio Book.mp3', title: 'Part 1' },
              { fileName: 'audiobook-tracks/part-2.mp3', title: 'Part 2' },
            ],
          },
        ],
      },
      format: BookFormatType.MP3,
      fileName: 'Audio Book.mp3',
    });
    storage.getFileStream.mockResolvedValue({
      stream: Readable.from(Buffer.from('track')),
      mimeType: 'audio/mpeg',
      size: 5,
    });
    const controller = new BookPublicationController(
      publicationService as never,
      bookService as never,
      storage as never,
    );

    await expect(
      controller.downloadBook(user, 'book-1', { track: '1' }, { headers: {} } as never, response as never),
    ).resolves.toBeDefined();

    expect(storage.getFileStream).toHaveBeenCalledWith('books/audiobook-tracks/part-2.mp3');
  });
});
